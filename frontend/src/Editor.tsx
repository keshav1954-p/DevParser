import { useEffect, useRef } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/java/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/typescript/register.js';
import Worker from 'monaco-editor/editor/editor.worker.js?worker';

editor.defineTheme('devparser-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7eaba0' },
    { token: 'keyword', foreground: '67daca' },
    { token: 'string', foreground: 'efd197' },
  ],
  colors: {
    'editor.background': '#132026',
    'editor.lineHighlightBackground': '#1a2d34',
    'editor.lineHighlightBorder': '#1a2d34',
    'editorLineNumber.foreground': '#739098',
    'editorCursor.foreground': '#52e6c4',
    'editor.selectionBackground': '#20534f',
  },
});
editor.defineTheme('devparser-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '507e75' },
    { token: 'keyword', foreground: '106375' },
    { token: 'string', foreground: 'a84132' },
  ],
  colors: {
    'editor.background': '#ffffff',
    'editor.lineHighlightBackground': '#f4faf8',
    'editor.lineHighlightBorder': '#f4faf8',
    'editorLineNumber.foreground': '#85989f',
    'editorCursor.foreground': '#007e70',
    'editor.selectionBackground': '#bdeee4',
  },
});
Object.assign(self, { MonacoEnvironment: { getWorker: () => new Worker() } });

export function Editor({
  current,
  onEdit,
}: {
  current: React.RefObject<editor.IStandaloneCodeEditor | null>;
  onEdit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const model = editor.createModel('# Write your Python code here\n', 'python');
    const instance = editor.create(host.current, {
      model,
      fontFamily: 'JetBrains Mono, monospace',
      fontSize: 14,
      lineHeight: 24,
      lineNumbersMinChars: 3,
      roundedSelection: true,
      automaticLayout: true,
      minimap: { enabled: false },
      padding: { top: 16 },
      ariaLabel: 'Source code',
      scrollBeyondLastLine: false,
    });
    current.current = instance;
    const listener = model.onDidChangeContent(onEdit);
    return () => {
      current.current = null;
      listener.dispose();
      instance.dispose();
      model.dispose();
    };
  }, []);
  return <div className="editor" ref={host} />;
}
