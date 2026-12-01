// Edit this file: the extension reloads, then this tab does.
import './content-script.css';

const badge = document.createElement('div');
badge.className = 'wer-sample-badge';
badge.textContent = 'webpack-ext-reloader sample';

document.documentElement.append(badge);
