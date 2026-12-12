import { configRead } from './config.js';
import { installHideEndscreenCards } from './endscreen-cards-controller.mjs';
import './endscreen-cards.css';

let endscreenCardsController = null;

export function userScriptStartEndscreenCards() {
  if (endscreenCardsController) {
    endscreenCardsController.sync();
    return endscreenCardsController;
  }

  endscreenCardsController = installHideEndscreenCards({
    readConfig: configRead,
    doc: document
  });

  return endscreenCardsController;
}
