const path = require('path');

const LANGUAGES = {
  javascript: { label: 'JavaScript', extension: '.js' },
  python: { label: 'Python', extension: '.py' },
  rust: { label: 'Rust', extension: '.rs' },
  go: { label: 'Go', extension: '.go' }
};

function quotePosix(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

// Runs inside the Linux sandbox container, where the project is mounted at /workspace.
function buildRunCommand(language, relativePath) {
  const spec = LANGUAGES[language];
  if (!spec) throw new Error(`Unsupported language: ${language}`);

  const file = relativePath.replace(/\\/g, '/');
  if (path.posix.extname(file).toLowerCase() !== spec.extension) {
    throw new Error(`Select a ${spec.extension} file to run as ${spec.label}.`);
  }
  if (file.startsWith('/') || file.split('/').includes('..')) {
    throw new Error('Select a file inside the project.');
  }

  const source = quotePosix(file);
  switch (language) {
    case 'javascript':
      return `node ${source}`;
    case 'python':
      return `python3 ${source}`;
    case 'rust':
      return `mkdir -p .ide-build && rustc --edition=2021 ${source} -o .ide-build/main && ./.ide-build/main`;
    case 'go':
      return `mkdir -p .ide-build && go build -o .ide-build/main ${source} && ./.ide-build/main`;
    default:
      throw new Error(`Unsupported language: ${language}`);
  }
}

module.exports = { LANGUAGES, buildRunCommand };
