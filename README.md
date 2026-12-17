# Mahorabot

Chrome extension for [Krillion Puffer Party](https://krillion.io/party). A narrow strip on the right reads the category, asks for answers, and can type them into the game.

## Set up another laptop

1. Install [Chrome](https://www.google.com/chrome/).
2. Clone this private repo. You need access to `robin-dabank-was-taken/krillbot`.

   ```bash
   git clone https://github.com/robin-dabank-was-taken/krillbot.git
   cd krillbot
   ```

3. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the `krillbot` folder.
4. Start Ollama (below) if you want answers without an API key.
5. Open a Puffer Party room. Click the toolbar wheel, or press **Alt+Shift+M**, to show the strip.
6. API keys stay in that browser. Paste them again on the new laptop if you use them. They are not in the git repo.

After any update, pull, then click **Reload** on the extension card and refresh the Krillion tab. An old tab shows “Extension context invalidated” until you refresh it.

## Ollama

The bot calls `http://127.0.0.1:11434`. With no saved key ready, the fast pass and the deeper pass each send one request there.

On Linux x86_64, from the repo:

```bash
./setup-ollama.sh
```

That needs `curl`, `tar`, and `zstd`. It installs Ollama into your home directory, starts it on port 11434, and pulls `qwen2.5:3b`. Run it again any time; it leaves an existing install in place.

On Windows or macOS, install Ollama from [ollama.com](https://ollama.com), then:

```bash
ollama pull qwen2.5:3b
```

Leave the Ollama app running. The extension looks for whatever chat models are installed. The fast pass uses the smallest, and the deeper pass uses the largest. With only `qwen2.5:3b`, both passes use that model.

## Modes

- **Base Form** types the next answer from plankton through krillion. It sends only while the puffer faces you, then types the next one.
- **Adapted Mode** does the same with deep cuts and krillions, a bit faster.
- **Ten Shadows** shows up to five answers for the tier you clicked last. Clicking one fills the box. You press send.

**Alt+Shift+R**, or the Refresh button, scrapes the current category again.

The library at the bottom of the strip keeps words said in rounds you have played. A wrong answer, shown with an orange strikethrough, is dropped.

## Answer sources

Each category makes two requests: one for the fast answers, then one for the rarer ones. A saved key is used only when it is off cooldown. Otherwise the bot uses Ollama, then a free host.

Optional keys on the strip:

- Gemini, from [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
- Groq, from [console.groq.com](https://console.groq.com). The free plan is about 10 requests a minute and 100 a day per model.
- Mistral, from [console.mistral.ai](https://console.mistral.ai). A free Mistral account cannot call the API until billing is turned on.
