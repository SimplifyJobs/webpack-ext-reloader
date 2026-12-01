// Edit this file: the popup reloads, as nothing accepts its updates. The
// extension keeps running either way.
import './popup.css';
import { title } from './title';

const api = globalThis.browser ?? globalThis.chrome;

const showTitle = () => {
  document.getElementById('title').textContent = title();
};
showTitle();

let clicks = 0;
const counter = document.getElementById('counter');
counter.addEventListener('click', () => {
  clicks += 1;
  counter.textContent = `Clicked ${clicks} times`;
});

// Without a callback, to get a promise in Firefox as well as in Chrome.
api.runtime
  .sendMessage({ type: 'greet' })
  .catch(() => undefined)
  .then((response) => {
    document.getElementById('greeting').textContent = response?.greeting ?? 'The background did not answer';
  });

// With the `hmr` option, a module can take the updates of the modules it
// imports instead of letting the page reload.
if (module.hot) {
  module.hot.accept('./title', showTitle);
}
