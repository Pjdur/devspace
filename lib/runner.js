const path = require('path');

const IS_WINDOWS = process.platform === 'win32';

const LANGUAGES = {
  javascript: { label: 'JavaScript', extension: '.js' },
  python: { label: 'Python', extension: '.py' },
  rust: { label: 'Rust', extension: '.rs' },
  go: { label: 'Go', extension: '.go' }
};

function quotePowerShell(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

function quotePosix(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildRunCommand(language, directory) {
  const spec = LANGUAGES[language];
  const source = path.join(directory, `main${spec.extension}`);
  const executable = path.join(directory, IS_WINDOWS ? 'main.exe' : 'main');

  if (IS_WINDOWS) {
    const sourcePath = quotePowerShell(source);
    const executablePath = quotePowerShell(executable);

    switch (language) {
      case 'javascript':
        return `& node ${sourcePath}`;
      case 'python':
        return `& python ${sourcePath}`;
      case 'rust':
        return `& rustc --edition=2021 ${sourcePath} -o ${executablePath}; if ($LASTEXITCODE -eq 0) { & ${executablePath} }`;
      case 'go':
        return `& go build -o ${executablePath} ${sourcePath}; if ($LASTEXITCODE -eq 0) { & ${executablePath} }`;
      default:
        throw new Error(`Unsupported language: ${language}`);
    }
  }

  const sourcePath = quotePosix(source);
  const executablePath = quotePosix(executable);
  switch (language) {
    case 'javascript':
      return `node ${sourcePath}`;
    case 'python':
      return `python3 ${sourcePath}`;
    case 'rust':
      return `rustc --edition=2021 ${sourcePath} -o ${executablePath} && ${executablePath}`;
    case 'go':
      return `go build -o ${executablePath} ${sourcePath} && ${executablePath}`;
    default:
      throw new Error(`Unsupported language: ${language}`);
  }
}

module.exports = { LANGUAGES, buildRunCommand };
