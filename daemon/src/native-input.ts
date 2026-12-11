import { setTimeout } from 'node:timers/promises';
import type { BrowserManager } from './browser.js';
import type { Command } from './protocol.js';

type MouseCommand = Extract<Command, { action: 'mouse' | 'input_mouse' }>;
type KeyCommand = Extract<Command, { action: 'keyboard' | 'input_keyboard' }>;
type SwipeCommand = Extract<Command, { action: 'swipe' }>;

export async function dispatchMouse(browser: BrowserManager, command: MouseCommand) {
  const type = (command.action === 'mouse' ? command.eventType : command.type) ?? 'mouseMoved';
  const { x = 0, y = 0, button = 'none', clickCount = 0, buttons, deltaX, deltaY, modifiers } = command;
  await browser.sendCDP('Input.dispatchMouseEvent', { type, x, y, button, clickCount, buttons,
    deltaX: type === 'mouseWheel' ? deltaX ?? 0 : deltaX, deltaY: type === 'mouseWheel' ? deltaY ?? 0 : deltaY, modifiers });
  return { dispatched: type };
}

export async function dispatchKeyboard(browser: BrowserManager, command: KeyCommand) {
  const type = (command.action === 'keyboard' ? command.eventType : command.type) ?? 'keyDown';
  const { text, key, code, modifiers, windowsVirtualKeyCode, nativeVirtualKeyCode, unmodifiedText,
    autoRepeat, isKeypad, location } = command;
  await browser.sendCDP('Input.dispatchKeyEvent', { type, text, key, code, modifiers, windowsVirtualKeyCode,
    nativeVirtualKeyCode, unmodifiedText, autoRepeat, isKeypad, location });
  return { dispatched: type };
}

export async function swipe(browser: BrowserManager, command: SwipeCommand) {
  const { startX = 200, startY = 400, distance = 300, direction } = command;
  const offsets = { up: [0, -distance], down: [0, distance], left: [-distance, 0], right: [distance, 0] };
  const [endX, endY] = direction ? [startX + offsets[direction][0], startY + offsets[direction][1]]
    : [command.endX ?? 200, command.endY ?? 100];
  const touch = (type: string, touchPoints: Array<{ x: number; y: number }>) =>
    browser.sendCDP('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', [{ x: startX, y: startY }]);
  try {
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', [{ x: startX + (endX - startX) * i / 10, y: startY + (endY - startY) * i / 10 }]);
      await setTimeout(16);
    }
  } finally {
    await touch('touchEnd', []);
  }
  return direction ? { swiped: direction } : { swiped: true, from: [startX, startY], to: [endX, endY] };
}
