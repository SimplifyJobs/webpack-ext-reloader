const path = require('node:path');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
// In a project of your own: require('webpack-ext-reloader')
const ExtensionReloader = require('..');

const browser = process.env.TARGET_BROWSER === 'firefox' ? 'firefox' : 'chrome';

/** Firefox runs the background as a script rather than as a service worker, and wants an id. */
function forFirefox(manifest) {
  return {
    ...manifest,
    background: { scripts: [manifest.background.service_worker] },
    browser_specific_settings: { gecko: { id: 'sample@webpack-ext-reloader' } },
    // The default policy of Firefox upgrades insecure requests, which keeps
    // the extension from reaching the reload server. Only do this in development.
    content_security_policy: { extension_pages: "script-src 'self'" },
  };
}

module.exports = {
  mode: 'development',
  // The default, `eval`, is not allowed by the content security policy of extensions.
  devtool: 'cheap-module-source-map',
  context: __dirname,
  entry: {
    background: './src/background.js',
    'content-script': './src/content-script.js',
    popup: './src/popup.js',
    options: './src/options.js',
  },
  output: {
    path: path.resolve(__dirname, 'dist', browser),
    filename: '[name].js',
    clean: true,
  },
  module: {
    rules: [
      {
        test: /\.css$/,
        use: [MiniCssExtractPlugin.loader, 'css-loader'],
      },
    ],
  },
  plugins: [
    // The entries are told apart by reading the manifest, so that is the
    // only option: it lets pages update in place instead of reloading.
    new ExtensionReloader({ hmr: true }),
    new MiniCssExtractPlugin(),
    new CopyWebpackPlugin({
      patterns: [
        {
          from: 'manifest.json',
          transform: (content) => {
            const manifest = JSON.parse(content.toString());
            return JSON.stringify(browser === 'firefox' ? forFirefox(manifest) : manifest, null, 2);
          },
        },
        { from: 'src/*.html', to: '[name][ext]' },
        // A style sheet that no script imports: a page links to it directly.
        { from: 'src/options.css', to: 'options.css' },
        { from: 'icons', to: 'icons' },
      ],
    }),
  ],
};
