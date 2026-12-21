import { sample } from './sample-fixture.mjs';
import { build } from 'esbuild';
import { cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
const out = process.env.MOYE_STAGE ? 'preview-ui/' : 'public/';
const pdf = 'node_modules/pdfjs-dist/';
await mkdir(out, { recursive: true });
for (const file of ['index.html', 'style.css', 'logo.svg', 'workspace.css', 'shortcuts.css', 'cover.svg'])
  await copyFile('src/' + file, out + file);
await copyFile(pdf + 'build/pdf.min.mjs', out + 'pdf.mjs');
await copyFile(pdf + 'build/pdf.worker.min.mjs', out + 'pdf.worker.mjs');
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs'])
  await cp(pdf + dir, out + dir, { recursive: true });
await cp('node_modules/katex/dist/fonts', out + 'fonts', { recursive: true });
await copyFile('node_modules/katex/dist/katex.min.css', out + 'katex.css');
await build({
  entryPoints: ['src/app.js'],
  outfile: out + 'app.js',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2023',
  external: ['./pdf.mjs'],
});

// A self-contained practice document. Only static ASCII strings go into this fixture.
const pages = [
  [
    '01   Reading with MoYe',
    'Open a document and highlight a sentence to ask a question.',
    'Choose Explain to unpack a term, or Translate to read in another language.',
    '',
    'Practice passage',
    'A recommendation system ranks items for each reader. Two readers may',
    'share a favorite book and still disagree on what to read next.',
    'Try selecting the passage and asking for a concrete example.',
    '',
    'Reading tip',
    'Check each answer against the document. A fluent answer can be wrong.',
  ],
  [
    '02   Comparing ideas',
    'A user preference vector can be split into two components.',
    'One component is parallel to a reference direction. The other is orthogonal.',
    '',
    'Example',
    'A reader might enjoy both mysteries and travel writing. The first interest',
    'can explain some choices without accounting for every choice.',
    '',
    'Try it',
    'Search for orthogonal using Ctrl+F. Select the paragraph and ask what',
    'the example explains and where the analogy breaks down.',
  ],
  [
    '03   Images and tables',
    'Drag a rectangle over the table below to capture it as an image.',
    'Choose a model with image support before sending the selection.',
    '',
    'Reading log                         Monday                 Tuesday',
    'Fiction                                    12                           18',
    'Nonfiction                              10                             8',
    'Total                                       22                           26',
    '',
    'Try it',
    'Which category gained more readers? Ask the model to show its work.',
  ],
  [
    '04   Working with sources',
    'Use the paperclip to attach notes, images or additional documents.',
    'Select a filename to inspect the content before sending your question.',
    '',
    'Try it',
    'Ask for a comparison of two sources. Request a quotation from each,',
    'then verify the quotations in the original documents.',
    '',
    'Privacy',
    'A remote model receives the material used to answer your question.',
    'Choose a local model for offline text analysis.',
  ],
];
await writeFile(out + 'sample.pdf', sample('sample.pdf', '', pages.length, { pages }).buffer);
