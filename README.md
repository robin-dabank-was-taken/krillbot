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
4. Start Ollama, Strata, or both (below). The strip lets you pick the one that is connected.
5. Open a Puffer Party room. Click the toolbar wheel, or press **Alt+Shift+M**, to show the strip.
6. API keys stay in that browser. Paste them again on the new laptop if you use them. They are not in the git repo.

After any update, pull, then click **Reload** on the extension card and refresh the Krillion tab. An old tab shows “Extension context invalidated” until you refresh it.

## Local model

Under **Advanced Settings**, one answer source is selected at a time.

**Waves** tries four steps, and stops as soon as one of them has answers:

1. The library, so a saved category can be played immediately.
2. The published sheets, requested as soon as the library is shown, or right away when the library has nothing. Those are the [KrillionHQ Daily Dive dataset](https://github.com/StruggleYang/krillion-dataset) (CC BY 4.0) and the full dated lists on krilliongame.com. Answers you added stay with the sheet list.
3. A saved key, or Ollama or Strata when one is connected.
4. An open model. This step runs only when the three above have nothing.

**Ollama** or **Strata** uses the library first, then asks only that model. A model that is not running is grayed out.

Ollama listens on `http://127.0.0.1:11434`. On Linux x86_64, from the repo:

```bash
./setup-ollama.sh
```

That installs Ollama into your home directory and pulls `qwen2.5:3b`. On Windows or macOS, install it from [ollama.com](https://ollama.com) and run `ollama pull qwen2.5:3b`. The fast pass uses the smallest installed chat model, and the deeper pass uses the largest.

Strata listens on `http://127.0.0.1:8080` with the model id `strata`. It needs a supported GPU and a working driver. On Linux or macOS:

```bash
./setup-strata.sh
```

On Windows, install from the [Strata releases](https://github.com/Niko1221/Strata/releases/latest) and start the server on port 8080. Thinking is turned off for these requests so the reply is the answer list.

## Modes

- **Base Form** mixes the tier it is on with a few answers from the next tier up. Too Clever is not one of those tiers. It sends only while the puffer faces you, then types the next one.
- **Adapted Mode** plays krillions in a random order, then deep cuts in a random order, a bit faster.
- **Ascendant** plays like another player. Each next answer is drawn at 30% plankton, 30% schooler, 20% rare, 15% deep cut, and 5% krillion. It sends while the puffer faces you.
- **Ten Shadows** shows up to five answers for the tier you clicked last. Clicking one fills the box. You press send.

Base Form, Adapted Mode, and Ascendant each roll their list once for the category. A word leaves that list only after it has been said. The list is not shuffled again when someone types or submits.

If the list is empty and the category is only a letter pattern, such as a word that starts with, ends with, or contains a phrase, the bot guesses words that fit and tags them **Guess**. A topic that happens to mention a letter, such as countries starting with B, does not get guesses.

When the category changes, the answer box is cleared immediately. Typing is a little quicker than a careful human. When the puffer turns red, the rest of the current name is filled in and sent at once, so a long name does not time out.

**Next game** is one choice. When the round ends, the bot clicks that button. Next round clicks Play again, which a 1v1 labels Rematch. New table clicks New table, which a 1v1 labels New opponent. Exit leaves the table.

**Alt+Shift+R**, or the ↻ button in the header, scrapes the current category again.

Heard answers are saved in the library and used first. A wrong answer is dropped. The strip does not list them.

## Answer sources

A saved key is used only when it is off cooldown. Waves moves on when a step has no answers or the request errors. An open model is the last step.

Ollama, Strata, and the optional keys are under **Advanced Settings** on the strip:

- Gemini, from [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
- Groq, from [console.groq.com](https://console.groq.com). The free plan is about 10 requests a minute and 100 a day per model.
- Mistral, from [console.mistral.ai](https://console.mistral.ai). A free Mistral account cannot call the API until billing is turned on.
- OpenAI, from [platform.openai.com/api-keys](https://platform.openai.com/api-keys). Waves uses `gpt-4.1-mini` for quick answers and `gpt-4.1` for long answers.
