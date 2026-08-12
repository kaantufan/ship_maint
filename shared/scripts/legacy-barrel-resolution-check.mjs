import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const packageDirectory = process.cwd();
const virtualSourcePath = path.join(packageDirectory, '.legacy-barrel-resolution-check.ts');
const sharedTypesPath = path.join(packageDirectory, 'types', 'index.ts');
const options = {
  allowImportingTsExtensions: true,
  baseUrl: path.join(packageDirectory, '..', 'frontend'),
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  skipLibCheck: true,
  strict: true,
  target: ts.ScriptTarget.ES2020,
};
const host = ts.createCompilerHost(options);
const originalFileExists = host.fileExists.bind(host);
const originalReadFile = host.readFile.bind(host);

host.fileExists = (fileName) => {
  if (fileName === virtualSourcePath) return true;
  return !fileName.includes(`${path.sep}node_modules${path.sep}zod${path.sep}`) && originalFileExists(fileName);
};
host.readFile = (fileName) => {
  if (fileName === virtualSourcePath) {
    return "import type { InventoryListParams } from '@shared/types';\nconst query: InventoryListParams = {};\nvoid query;\n";
  }
  return originalReadFile(fileName);
};
host.resolveModuleNames = (moduleNames, containingFile) => moduleNames.map((moduleName) => {
  if (moduleName === '@shared/types') {
    return {
      resolvedFileName: sharedTypesPath,
      extension: ts.Extension.Ts,
      isExternalLibraryImport: false,
    };
  }

  return ts.resolveModuleName(moduleName, containingFile, options, host).resolvedModule;
});

const program = ts.createProgram({
  rootNames: [virtualSourcePath],
  options,
  host,
});
const diagnostics = ts.getPreEmitDiagnostics(program);

if (diagnostics.length > 0) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (fileName) => fileName,
    getCurrentDirectory: () => packageDirectory,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
} else {
  console.log('Legacy @shared/types source-barrel resolution passed without zod resolution.');
}
