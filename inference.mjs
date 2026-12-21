import { partition } from './src/partition.js';
import { getLlama, LlamaChatSession, QwenChatWrapper } from 'node-llama-cpp';
import { fileURLToPath } from 'node:url';

let model, sequence, controller;
async function load() {
  const llama = await getLlama({
    gpu: process.env.PDF_CPU ? false : 'vulkan',
    build: 'never',
    progressLogs: false,
  });
  const path = fileURLToPath(new URL('./models/qwen.gguf', import.meta.url));
  model = await llama.loadModel({ modelPath: path, gpuLayers: process.env.PDF_CPU ? 0 : 'auto' });
  const context = await model.createContext({ contextSize: 8192, batchSize: 512, threads: 6 });
  sequence = context.getSequence();
  console.log('Inference ready:', llama.gpu || 'CPU');
}
process.on('disconnect', () => process.exit(0));
process.on('message', async (data) => {
  if (data.stop) return controller?.abort();
  controller = new AbortController();
  let session;
  try {
    if (!sequence) {
      try {
        await load();
      } catch (err) {
        console.error(err.message);
        process.send({ loadFailed: true });
        return;
      }
    }
    const { signal } = controller;
    signal.throwIfAborted();
    const { system, history, text, question, scope } = data;
    const size = (s) => model.tokenize(s).length;
    if (data.plan) {
      const chunks = partition(data.plan, 5550, size);
      process.send({ done: true, chunks });
      return;
    }
    const budget = 8192 - 1750 - size(system + question + scope);
    if (size(text) > budget || budget < 128) throw Error('引用或问题太长，请缩短后再试。');
    let remaining = budget - size(text);
    const turns = [];
    for (const item of history.slice().reverse()) {
      remaining -= size(item.question + item.answer) + 32;
      if (remaining < 0) break;
      turns.unshift({ type: 'user', text: item.question }, { type: 'model', response: [item.answer] });
    }
    await sequence.clearHistory();
    session = new LlamaChatSession({
      contextSequence: sequence,
      chatWrapper: new QwenChatWrapper({ thoughts: 'discourage' }),
      systemPrompt: system,
    });
    if (turns.length) session.setChatHistory([{ type: 'system', text: system }, ...turns]);
    const before = sequence.tokenMeter.getState();
    let sent = false;
    const result = await session.prompt(
      scope + '原文：\n' + text + '\n\n用户问题：' + question + ' /no_think',
      {
        signal,
        temperature: 0.3,
        topP: 0.85,
        topK: 20,
        maxTokens: data.partial ? 420 : 1500,
        onTextChunk: (chunk) => {
          if (chunk) {
            sent = true;
            process.send({ delta: chunk });
          }
        },
      },
    );
    if (!sent && result) process.send({ delta: result });
    const { usedInputTokens: input, usedOutputTokens: output } = sequence.tokenMeter.diff(before);
    process.send({ done: true, usage: { input, output, total: input + output } });
  } catch (err) {
    if (controller.signal.aborted) process.send({ done: true });
    else {
      console.error(err.message);
      process.send({ error: err.message });
    }
  } finally {
    session?.dispose({ disposeSequence: false });
  }
});
