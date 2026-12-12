import { configRead } from './config.js';
import { installOledBlackTheme } from './oled-black-theme-controller.mjs';
import './oled-black-theme.css';

let oledThemeController = null;

export function userScriptStartOledBlackTheme() {
  if (oledThemeController) {
    oledThemeController.sync();
    return oledThemeController;
  }

  oledThemeController = installOledBlackTheme({
    readConfig: configRead,
    doc: document
  });

  return oledThemeController;
}
