// Edit this file: the whole extension reloads, and so do the tabs running
// the content script.
const api = globalThis.browser ?? globalThis.chrome;

api.runtime.onInstalled.addListener(() => {
  console.info('Sample extension installed');
});

// A message of the extension itself, to show that the reloader leaves the
// extension's own messaging alone.
api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'greet') {
    sendResponse({ greeting: 'Hello from the background' });
  }
});
