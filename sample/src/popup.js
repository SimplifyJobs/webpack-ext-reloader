// Edit this file: only the popup reloads, the extension keeps running.
import './popup.css';

const api = globalThis.browser ?? globalThis.chrome;

document.getElementById('title').textContent = 'Hello from the popup';

let clicks = 0;
const counter = document.getElementById('counter');
counter.addEventListener('click', () => {
  clicks += 1;
  counter.textContent = `Clicked ${clicks} times`;
});

api.runtime.sendMessage({ type: 'greet' }, (response) => {
  document.getElementById('greeting').textContent = response?.greeting ?? 'The background did not answer';
});
