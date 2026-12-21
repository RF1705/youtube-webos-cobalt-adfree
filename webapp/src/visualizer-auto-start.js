import { configRead } from './config.js';
import { installVisualizerAutoStart } from './visualizer-auto-start-controller.mjs';

let autoStartController = null;

export function userScriptStartVisualizerAutoStart() {
  if (autoStartController) {
    autoStartController.sync();
    return autoStartController;
  }

  autoStartController = installVisualizerAutoStart({
    readConfig: configRead,
    doc: document,
    win: window
  });

  return autoStartController;
}
