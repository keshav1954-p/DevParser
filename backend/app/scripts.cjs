// Trusted worker. No project lookup, module resolution, package scripts or emit.
const ts = require('typescript'),
  fs = require('node:fs');
const { language, code, checks } = JSON.parse(fs.readFileSync(0, 'utf8'));
const typed = language === 'typescript',
  file = typed ? 'input.ts' : 'input.js';
const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
const nodes = [],
  findings = [],
  statuses = { typescript: 'passed' };
function position(offset) {
  const { line, character } = tree.getLineAndCharacterOfPosition(offset);
  return { line: line + 1, column: Array.from(code.slice(offset - character, offset)).length + 1 };
}
function walk(n, depth, parent) {
  const fn = ts.isFunctionLike(n),
    scope = fn || ts.isClassLike(n) || ts.isInterfaceDeclaration(n);
  if (
    scope ||
    ts.isStatement(n) ||
    ts.isVariableDeclaration(n) ||
    ts.isCallExpression(n) ||
    ts.isAwaitExpression(n) ||
    ts.isNewExpression(n)
  ) {
    const name = (
      n.moduleSpecifier ||
      n.name ||
      (fn && n.parent.name) ||
      (n.expression && ts.isCallExpression(n) && n.expression)
    )?.getText?.(tree);
    const end = position(n.end);
    nodes.push({
      ...position(n.getStart(tree)),
      end_line: end.line,
      end_column: end.column,
      kind: ts.isVariableStatement(n) ? 'VariableStatement' : ts.SyntaxKind[n.kind],
      name,
      depth,
      parent,
      superclass: n.heritageClauses?.map((h) => h.getText(tree)).join(' '),
      method: ts.isMethodDeclaration(n),
      modifiers: n.modifiers?.map((m) => m.getText(tree)),
      type: n.type?.getText(tree),
      parameters: n.parameters?.map((p) => p.getText(tree)),
    });
    if (scope) {
      depth++;
      parent = name || parent;
    }
  }
  ts.forEachChild(n, (c) => walk(c, depth, parent));
}
const problem = tree.parseDiagnostics[0];
let syntax_error = problem ? position(problem.start) : null;
if (!problem) walk(tree, 0, null);
function finding(source, rule_id, line, column, severity) {
  findings.push({
    source,
    id: source + '-' + findings.length,
    rule_id,
    title: rule_id,
    category: 'quality',
    description:
      {
        TS2322: 'Assigned value has an incompatible type.',
        TS2345: 'Argument type is incompatible with the parameter.',
        TS2367: 'Compared types have no overlap.',
        TS2554: 'Unexpected argument count.',
        TS2451: 'Block-scoped variable is redeclared.',
        TS2393: 'Duplicate function implementation.',
        'no-unused-vars': 'Unused declaration.',
        '@typescript-eslint/no-unused-vars': 'Unused declaration.',
        'no-undef': 'Name is not defined in this isolated file.',
        complexity: 'Cyclomatic complexity exceeds 10.',
      }[rule_id] || rule_id.replaceAll('-', ' '),
    start_line: line,
    column,
    severity,
  });
}
if ((checks.length || !typed) && !problem) {
  const { Linter } = require('eslint');
  const rules = checks.includes('bugs')
    ? {
        'no-dupe-keys': 'error',
        'no-unreachable': 'error',
        'no-constant-condition': 'warn',
        eqeqeq: 'warn',
        'no-self-assign': 'error',
        ...(typed
          ? { '@typescript-eslint/no-unused-vars': 'warn' }
          : { 'no-unused-vars': 'warn', 'no-undef': 'error' }),
      }
    : {};
  if (checks.includes('complexity')) rules.complexity = ['warn', 10];
  const config = {
    files: ['**/*.{js,ts}'],
    languageOptions: {
      globals: { console: 'readonly', setTimeout: 'readonly' },
      ...(typed
        ? {
            parser: require('@typescript-eslint/parser'),
            parserOptions: { project: false, projectService: false },
          }
        : {}),
    },
    plugins: typed ? { '@typescript-eslint': require('@typescript-eslint/eslint-plugin') } : {},
    rules,
  };
  const messages = new Linter().verify(code, [config], { filename: file, allowInlineConfig: false });
  statuses.eslint = 'passed';
  for (const m of messages) {
    if (!m.ruleId) {
      statuses.eslint = 'failed';
      if (m.fatal && !typed) syntax_error = { line: m.line, column: m.column };
      continue;
    }
    finding(
      'eslint',
      m.ruleId,
      m.line,
      Array.from(code.split(/\r\n?|\n/)[m.line - 1].slice(0, m.column - 1)).length + 1,
      m.severity === 2 ? 'error' : 'warning',
    );
  }
  if (typed && checks.includes('bugs')) {
    const options = {
      noEmit: true,
      noResolve: true,
      noLib: true,
      types: [],
      strict: true,
      target: ts.ScriptTarget.ESNext,
    };
    const host = {
      getSourceFile: (p) => (p === file ? tree : undefined),
      fileExists: (p) => p === file,
      readFile: (p) => (p === file ? code : undefined),
      getDefaultLibFileName: () => '',
      getCurrentDirectory: () => '',
      getCanonicalFileName: (p) => p,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      writeFile: () => {
        throw Error();
      },
    };
    const program = ts.createProgram([file], options, host);
    for (const d of program.getSemanticDiagnostics(tree)) {
      if (![2322, 2345, 2367, 2554, 2451, 2393].includes(d.code)) continue;
      const pos = position(d.start);
      finding('tsc', 'TS' + d.code, pos.line, pos.column, 'error');
    }
    statuses.tsc = 'passed';
  }
}
if (!checks.length) delete statuses.eslint;
if (syntax_error) statuses.typescript = 'invalid';
process.stdout.write(
  JSON.stringify({ language, structure: { nodes, syntax_error }, findings, statuses }),
);
