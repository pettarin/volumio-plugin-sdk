'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const libQ = require('kew');

// v-conf is GPL-3.0: the plugin loads Volumio's copy rather than ship one. The tests use the devDependency.
const VConf = (() => {
  try {
    return require('/volumio/node_modules/v-conf');
  } catch {
    return require('v-conf');
  }
})();

const UNIT = '{{id}}.service';

// Volumio creates one instance with `new` and calls the methods below.
// Every method Volumio calls returns a kew promise (libQ): Volumio rejects
// async functions and native Promises ("does not return adequate promise").
module.exports = class {{className}} {
  constructor(context) {
    this.context = context;
    this.commandRouter = context.coreCommand;
    this.logger = context.logger;
  }

  // Volumio copies these files to /data/configuration/<type>/<id>/ on first start.
  getConfigurationFiles() {
    return ['config.json'];
  }

  onVolumioStart() {
    this.config = new VConf();
    this.config.loadFile(this.configFile('config.json'));
    return libQ.resolve();
  }

  onStart() {
    this.strings = this.loadStrings();
    this.writeMessage();
    return this.systemctl('start');
  }

  onStop() {
    return this.systemctl('stop');
  }

  // The settings page: UIConfig.json, translated, with the saved values filled in.
  getUIConfig() {
    const lang = this.commandRouter.sharedVars.get('language_code');
    return this.commandRouter
      .i18nJson(this.file(`i18n/strings_${lang}.json`), this.file('i18n/strings_en.json'), this.file('UIConfig.json'))
      .then((uiconf) => {
        uiconf.sections[0].content[0].value = this.config.get('message');
        return uiconf;
      });
  }

  // Called by the Save button of the settings page (onSave in UIConfig.json).
  saveSettings(data) {
    this.config.set('message', data.message);
    this.writeMessage();
    return this.systemctl('restart').then(() => {
      this.commandRouter.pushToastMessage('success', this.strings.PLUGIN_NAME, this.strings.SAVED);
    });
  }

  writeMessage() {
    fs.writeFileSync(this.configFile('message'), `${this.config.get('message')}\n`);
  }

  systemctl(verb) {
    const defer = libQ.defer();
    execFile('sudo', ['-n', 'systemctl', verb, UNIT], (error, stdout, stderr) => {
      if (!error) return defer.resolve();
      this.logger.error(`{{id}}: systemctl ${verb} ${UNIT}: ${stderr.trim() || error.message}`);
      return defer.reject(error);
    });
    return defer.promise;
  }

  // The plugin's own strings in the user's language, English for any missing key.
  loadStrings() {
    const read = (lang) => {
      try {
        return JSON.parse(fs.readFileSync(this.file(`i18n/strings_${lang}.json`), 'utf8'));
      } catch {
        return {};
      }
    };
    return { ...read('en'), ...read(this.commandRouter.sharedVars.get('language_code')) };
  }

  configFile(name) {
    return this.commandRouter.pluginManager.getConfigurationFile(this.context, name);
  }

  file(name) {
    return path.join(__dirname, name);
  }
};
