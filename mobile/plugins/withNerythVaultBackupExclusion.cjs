const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withAppDelegate,
  withDangerousMod,
} = require('expo/config-plugins');

const DEFAULT_EVIDENCE_ROOT_DIRECTORY_NAME = 'NerythEvidence';
const APP_DELEGATE_CLASS = /\bclass\s+AppDelegate\b[^\{]*\{/g;
const LAUNCH_METHOD = /(?:override\s+)?func\s+application\s*\([\s\S]*?didFinishLaunchingWithOptions[\s\S]*?\)\s*(?:async\s+)?(?:throws\s+)?->\s*Bool\s*\{/;

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup><exclude domain="root" path="." /></cloud-backup>
  <device-transfer><exclude domain="root" path="." /></device-transfer>
</data-extraction-rules>
`;

const FULL_BACKUP_RULES = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content><exclude domain="root" path="." /></full-backup-content>
`;

function findMatchingBrace(contents, openingBraceIndex) {
  let depth = 0;
  let state = 'code';
  let blockCommentDepth = 0;

  for (let index = openingBraceIndex; index < contents.length; index += 1) {
    const character = contents[index];
    const next = contents[index + 1];

    if (state === 'line-comment') {
      if (character === '\n') state = 'code';
      continue;
    }
    if (state === 'block-comment') {
      if (character === '/' && next === '*') {
        blockCommentDepth += 1;
        index += 1;
      } else if (character === '*' && next === '/') {
        blockCommentDepth -= 1;
        index += 1;
        if (blockCommentDepth === 0) state = 'code';
      }
      continue;
    }
    if (state === 'string') {
      if (character === '\\') {
        index += 1;
      } else if (character === '"') {
        state = 'code';
      }
      continue;
    }
    if (state === 'multiline-string') {
      if (contents.slice(index, index + 3) === '"""') {
        state = 'code';
        index += 2;
      }
      continue;
    }

    if (character === '/' && next === '/') {
      state = 'line-comment';
      index += 1;
    } else if (character === '/' && next === '*') {
      state = 'block-comment';
      blockCommentDepth = 1;
      index += 1;
    } else if (contents.slice(index, index + 3) === '"""') {
      state = 'multiline-string';
      index += 2;
    } else if (character === '"') {
      state = 'string';
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth -= 1;
      if (depth === 0) return index;
      if (depth < 0) break;
    }
  }

  throw new Error('Neryth backup exclusion found an unbalanced Swift AppDelegate class');
}

function locateExactAppDelegate(contents) {
  const matches = [...contents.matchAll(APP_DELEGATE_CLASS)];
  if (matches.length !== 1) {
    throw new Error('Neryth backup exclusion could not locate exact Swift AppDelegate class');
  }
  const classOpeningBrace = matches[0].index + matches[0][0].lastIndexOf('{');
  return {
    start: matches[0].index,
    openingBrace: classOpeningBrace,
    end: findMatchingBrace(contents, classOpeningBrace),
  };
}

function validateEvidenceRootDirectoryName(value) {
  const name = value ?? DEFAULT_EVIDENCE_ROOT_DIRECTORY_NAME;
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new Error('Neryth evidence backup-exclusion root must be a safe directory name');
  }
  return name;
}

function ensureFoundationImport(contents) {
  if (/^\s*(?:internal\s+)?import\s+Foundation\s*$/m.test(contents)) return contents;
  return `import Foundation\n${contents}`;
}

function assertPatchedSwiftAppDelegate(contents) {
  const appDelegate = locateExactAppDelegate(contents);
  const classBody = contents.slice(appDelegate.openingBrace + 1, appDelegate.end);
  if (!classBody.includes('try excludeNerythVaultFromBackup()')) {
    throw new Error('Neryth backup exclusion launch injection is missing');
  }
  if (!classBody.includes('private func excludeNerythVaultFromBackup() throws')) {
    throw new Error('Neryth backup exclusion helper injection is missing');
  }
  if (classBody.includes('try?')) {
    throw new Error('Neryth backup exclusion must not fail open');
  }
  return contents;
}

function patchSwiftAppDelegate(contents, options = {}) {
  const evidenceRootDirectoryName = validateEvidenceRootDirectoryName(options.evidenceRootDirectoryName);
  const withFoundation = ensureFoundationImport(contents);
  const appDelegate = locateExactAppDelegate(withFoundation);
  const originalClassBody = withFoundation.slice(appDelegate.openingBrace + 1, appDelegate.end);
  const hasCall = originalClassBody.includes('try excludeNerythVaultFromBackup()');
  const hasHelper = originalClassBody.includes('private func excludeNerythVaultFromBackup() throws');
  if (hasCall || hasHelper) {
    if (!(hasCall && hasHelper)) {
      throw new Error('Neryth backup exclusion found a partial Swift AppDelegate injection');
    }
    return assertPatchedSwiftAppDelegate(withFoundation);
  }

  const launchMatch = LAUNCH_METHOD.exec(originalClassBody);
  if (!launchMatch) {
    throw new Error('Neryth backup exclusion could not locate AppDelegate launch hook');
  }
  const methodOpeningBrace = appDelegate.openingBrace + 1 + launchMatch.index + launchMatch[0].lastIndexOf('{');
  const methodLineStart = withFoundation.lastIndexOf('\n', methodOpeningBrace) + 1;
  const methodIndent = withFoundation.slice(methodLineStart, methodOpeningBrace).match(/^\s*/)?.[0] ?? '  ';
  const bodyIndent = `${methodIndent}  `;
  const launchGuard = `
${bodyIndent}do {
${bodyIndent}  try excludeNerythVaultFromBackup()
${bodyIndent}} catch {
${bodyIndent}  fatalError("Neryth protected data backup exclusion failed")
${bodyIndent}}`;
  const withLaunchGuard = `${withFoundation.slice(0, methodOpeningBrace + 1)}${launchGuard}${withFoundation.slice(methodOpeningBrace + 1)}`;

  const shiftedAppDelegate = locateExactAppDelegate(withLaunchGuard);
  const helper = `

  private struct NerythBackupExcludedRoot {
    let directory: FileManager.SearchPathDirectory
    let relativePath: String
  }

  private var nerythBackupExcludedRoots: [NerythBackupExcludedRoot] {
    [
      // SQLite database, WAL, and SHM files inherit this directory exclusion.
      NerythBackupExcludedRoot(directory: .documentDirectory, relativePath: "SQLite"),
      // Reserved hook for private operational evidence when that feature is enabled.
      NerythBackupExcludedRoot(directory: .applicationSupportDirectory, relativePath: "${evidenceRootDirectoryName}"),
    ]
  }

  private func excludeNerythVaultFromBackup() throws {
    for protectedRoot in nerythBackupExcludedRoots {
      guard var directory = FileManager.default.urls(
        for: protectedRoot.directory,
        in: .userDomainMask
      ).first else {
        throw NSError(domain: "com.neryth.cmms.backup-exclusion", code: 1)
      }
      directory.appendPathComponent(protectedRoot.relativePath, isDirectory: true)
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: true
      )
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
    }
  }
`;
  const patched = `${withLaunchGuard.slice(0, shiftedAppDelegate.end)}${helper}${withLaunchGuard.slice(shiftedAppDelegate.end)}`;
  return assertPatchedSwiftAppDelegate(patched);
}

function withNerythVaultBackupExclusion(config, options = {}) {
  const evidenceRootDirectoryName = validateEvidenceRootDirectoryName(options.evidenceRootDirectoryName);
  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:allowBackup'] = 'false';
    application.$['android:fullBackupContent'] = '@xml/neryth_backup_rules';
    application.$['android:dataExtractionRules'] = '@xml/neryth_data_extraction_rules';
    return mod;
  });
  config = withDangerousMod(config, ['android', (mod) => {
    const resourceDirectory = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(resourceDirectory, { recursive: true });
    fs.writeFileSync(path.join(resourceDirectory, 'neryth_backup_rules.xml'), FULL_BACKUP_RULES);
    fs.writeFileSync(path.join(resourceDirectory, 'neryth_data_extraction_rules.xml'), DATA_EXTRACTION_RULES);
    return mod;
  }]);
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== 'swift') throw new Error('Neryth backup exclusion requires Swift AppDelegate');
    mod.modResults.contents = patchSwiftAppDelegate(mod.modResults.contents, { evidenceRootDirectoryName });
    return mod;
  });
  return config;
}

module.exports = withNerythVaultBackupExclusion;
module.exports.assertPatchedSwiftAppDelegate = assertPatchedSwiftAppDelegate;
module.exports.patchSwiftAppDelegate = patchSwiftAppDelegate;
