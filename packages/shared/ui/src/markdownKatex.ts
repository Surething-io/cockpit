// Loaded on demand by MarkdownRenderer (see lazyModule.ts): KaTeX and its
// stylesheet only reach the browser once a message actually contains math.
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

export default rehypeKatex;
