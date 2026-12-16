import { useEffect, useRef } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/languages/definitions/python/register.js';
import Worker from 'monaco-editor/editor/editor.worker.js?worker';

Object.assign(self, { MonacoEnvironment: { getWorker: () => new Worker() } });

export function Editor({ current, onEdit }: {
  current: React.RefObject<editor.IStandaloneCodeEditor | null>;
  onEdit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const model = editor.createModel('# Write your Python code here\n', 'python');
    const instance = editor.create(host.current, {
      model, theme: 'vs-dark', automaticLayout: true, minimap: { enabled: false },
      padding: { top: 16 }, ariaLabel: 'Python source code', scrollBeyondLastLine: false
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


