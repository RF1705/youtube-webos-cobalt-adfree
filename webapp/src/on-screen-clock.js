import { configRead } from './config.js';
import { installOnScreenClock } from './on-screen-clock-controller.mjs';
import './on-screen-clock.css';

let clockController = null;

export function userScriptStartOnScreenClock() {
  if (clockController) {
    clockController.sync();
    return clockController;
  }

  clockController = installOnScreenClock({
    readConfig: configRead,
    doc: document,
    win: window
  });

  return clockController;
}
