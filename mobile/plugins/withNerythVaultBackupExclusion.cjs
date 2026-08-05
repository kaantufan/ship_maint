const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withAppDelegate,
  withDangerousMod,
} = require('expo/config-plugins');

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup><exclude domain="root" path="." /></cloud-backup>
  <device-transfer><exclude domain="root" path="." /></device-transfer>
</data-extraction-rules>
`;

const FULL_BACKUP_RULES = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content><exclude domain="root" path="." /></full-backup-content>
`;

function patchSwiftAppDelegate(contents) {
  if (contents.includes('excludeNerythVaultFromBackup()')) return contents;
  const signature = /(didFinishLaunchingWithOptions[\s\S]*?\) -> Bool \{\n)/;
  if (!signature.test(contents)) throw new Error('Neryth backup exclusion could not locate Swift launch hook');
  const withCall = contents.replace(signature, '$1    excludeNerythVaultFromBackup()\n');
  const finalBrace = withCall.lastIndexOf('\n}');
  if (finalBrace < 0) throw new Error('Neryth backup exclusion could not locate AppDelegate boundary');
  const helper = `

  private func excludeNerythVaultFromBackup() {
    guard var directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
      .appendingPathComponent("SQLite", isDirectory: true) else { return }
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? directory.setResourceValues(values)
  }`;
  return `${withCall.slice(0, finalBrace)}${helper}${withCall.slice(finalBrace)}`;
}

function withNerythVaultBackupExclusion(config) {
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
    mod.modResults.contents = patchSwiftAppDelegate(mod.modResults.contents);
    return mod;
  });
  return config;
}

module.exports = withNerythVaultBackupExclusion;
module.exports.patchSwiftAppDelegate = patchSwiftAppDelegate;
