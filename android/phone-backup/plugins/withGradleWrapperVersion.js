const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const DEFAULT_GRADLE_VERSION = '8.14.9';

/**
 * Updates Android's gradle-wrapper.properties during prebuild/EAS builds
 * so the generated wrapper uses the configured Gradle version.
 */
module.exports = function withGradleWrapperVersion(config, props = {}) {
  const version = String(props.version || DEFAULT_GRADLE_VERSION).trim();
  if (!/^\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid Gradle version "${version}" passed to withGradleWrapperVersion.`);
  }

  return withDangerousMod(config, [
    'android',
    async (configWithMod) => {
      const wrapperPropsPath = path.join(
        configWithMod.modRequest.platformProjectRoot,
        'gradle',
        'wrapper',
        'gradle-wrapper.properties'
      );

      if (!fs.existsSync(wrapperPropsPath)) {
        return configWithMod;
      }

      const targetUrl = `https\\://services.gradle.org/distributions/gradle-${version}-bin.zip`;
      const contents = fs.readFileSync(wrapperPropsPath, 'utf8');
      const distributionLine = `distributionUrl=${targetUrl}`;
      const updated = /^distributionUrl=.*$/m.test(contents)
        ? contents.replace(/^distributionUrl=.*$/m, distributionLine)
        : `${contents.trimEnd()}\n${distributionLine}\n`;

      if (updated !== contents) {
        fs.writeFileSync(wrapperPropsPath, updated, 'utf8');
      }

      return configWithMod;
    },
  ]);
};
