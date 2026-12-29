# Ikarus Auto Image

A **Lumiverse extension** for **text replacement, prompt building automation, and filter / character management** during roleplay. You write the rules once (what a name, a phrase or a situation should turn into), and the extension builds the image prompt for you: the AI writes less, the prompt stays correct for your model, and every character keeps her own wording, filters and outfits.

It can also be used as a plain inline auto image generator: it detects `[pic prompt="..."]` tags in LLM responses and generates images inline using Lumiverse's image generation, or your own Forge Neo / ComfyUI server. As simple or as customised as you want.

## Features

- **Auto Image Detection** - automatically finds `[pic prompt="..."]` tags in AI responses and generates images
- **Three Generation Modes** - **Together** puts the picture right in the reply, between the paragraphs, like a visual novel. **Separate** generates the images after the message with a second AI call that reads the finished reply. **Standalone** reads the last X messages and generates X images in chronological order, automatically after each reply or manually on demand, without touching the roleplay text
- **Image Viewer** - standalone mode comes with a resizable, draggable floating viewer, or the same viewer as a gallery tab in the sidebar for people who keep it open next to the chat
  Floating standalone viewer
  <img width="1351" height="1052" alt="image" src="https://github.com/user-attachments/assets/88cb97b6-1a0a-4b9a-a852-fd25f98bf16c" />

  Widget viewer
  <img width="1305" height="1274" alt="image" src="https://github.com/user-attachments/assets/cad25c6d-9af6-4c46-94e6-92842f3ee05c" />

  <img width="501" height="182" alt="image" src="https://github.com/user-attachments/assets/0503d39a-3a34-4232-b5e8-3824fdf00e31" />

  Both come with a diaporama mode that auto switch X delay of second to not have to click next ! Image are saved by chat.

- **Auto Switch** - the Auto checkbox also sits in the gallery tab header, so auto generation can be toggled without opening the studio
- **Prompt Presets** - save and switch between different prompt injection presets
- **Prompt Injection Positions** - System, User, AI, Append to User Message, or Macro Mode
- **Macro Mode** - use `{{ikarus_image_prompt}}` anywhere in your own prompt preset
- **Auto-Fix Pic Format** - fixes malformed `pic prompt="..."` formats before extraction
- **Optional `/sd` Filtering** - can also filter native `/sd` and `/imagine` prompts
  <img width="1000" height="343" alt="image" src="https://github.com/user-attachments/assets/27e356fb-0ea9-48e8-843b-2e88fb2c1b4d" />

- **Character Prompts** - per-character prompt slots (5 per card) plus an appended prefix
- **Global Prompt Prefix** - a positive/negative prefix applied to every prompt, with reusable named pairs
- **Text Replacements** - trigger-based find-and-replace for image prompts: swap any word or sentence for your own text, with parent/child rules and trigger groups
- **First Full, Rest Dedupe** - first match gets the full replacement, later matches can use a shorter tag
- **Prompt Filters** - conditional actions (remove, append, replace) on generated prompts, positive or negative side
- **Global/Character Scope** - replacements and filters can be global or locked to specific character cards
- **Global Replacement Manager** - popup window with folder/category organization, search and full CRUD
- **Three Prompt Fields** - Tags (Illustrious), Caption (Anima recommended) and Krea 2 (full natural language): each entry holds one replacement per field, switchable
- **Double Cleaner** - removes duplicate tags after processing
- **AI Edit** - ask an AI connection profile to edit, create or delete your character replacements, with a preview before anything is applied
  <img width="1009" height="260" alt="image" src="https://github.com/user-attachments/assets/78f0f4fe-b811-43a8-aad0-1f1f10e1fe11" />
  <img width="987" height="952" alt="image" src="https://github.com/user-attachments/assets/a937fedf-ca7c-4658-94e8-9eba15f4d10f" />


- **Scene Library** - a per-character notebook of recurring characters, locations and outfits, injected into the prompt with `{SceneCharacterLibrary}` and updated by a review pass
- **Direct Backends (optional)** - by default images go through Lumiverse's own image generation; on top of that you can bypass Lumiverse and connect the extension directly to Forge Neo or ComfyUI, with multiple presets per connection to switch quickly

## Installation

1. Open Lumiverse
2. Go to **Settings** -> **Extensions** -> **Add Extension**
3. Paste this repo URL: `https://github.com/IkarusV/IkarusAutoImageLumiverse`
4. Click Add, enable the extension and grant the permissions it asks for
5. Reload the tab

## Usage

1. Pick an image connection in the Ikarus Auto Image panel
2. Open a chat and open the **Ikarus Auto Image** drawer tab
3. The prompt injection is on by default and asks the model to write `[pic prompt="..."]` tags
4. Reply in the chat and the tags are replaced with images

### Generation Modes

- **Together** - the model writes the pic tags in its reply and the images are inserted between the paragraphs as the reply streams in.
- **Separate** - the reply is written first, then a second AI call reads it and fills its image slots with images.
- **Standalone** - a studio that reads the last X messages and generates X images in chronological order. It can run automatically after each reply or from the Generate button. The result is saved to the chat and its gallery.

### Replacements

Replacements are **text replacements**: they find trigger words in the image prompt and swap them for your own text. It does not have to be an image tag; you can replace a name, a sentence, a mistake, whatever you want the model to stop writing itself. The point is to automate a good prompt: the AI writes less and the prompt stays correct for your model, which saves tokens and keeps the wording consistent.

<img width="1127" height="1235" alt="image" src="https://github.com/user-attachments/assets/ff86c39c-266d-4f85-bcb7-e40d06f35bb8" />

<img width="1031" height="1204" alt="image" src="https://github.com/user-attachments/assets/010fb804-8c74-4625-95a6-95de27bf3f85" />



Example:
- **Trigger:** `Bloom, Dragon fire Fairy, Bloom winx`
- **Replace:** `<lora:AnimaBloom:1>Bloom, fairy wings, red hair`

- **Trigger groups:** every trigger is a comma-separated list of aliases. Extra groups narrow when the rule applies: `OR` (any), `AND` (all), `XOR` (exactly one), `NOR` (none).
- **Child rules:** a rule can be a child of another rule. With the `CHILD` mode it only fires after its parent fired, and its extra groups add conditions. For example: parent `Erza` fires, then the child `armor` fires only if the word `armor` is also in the prompt. That is how a big table (a character and all her outfits, weapons, forms) stays a few simple rules.
- **First full, rest dedupe:** the first match writes the full replacement, later matches of the same rule can use a shorter `short tag`.
- **Replace modes:** `first`, `all`, or `first_full`.
- **Priority:** higher rules run first, so you can control which rule wins.
- **Protected text:** text a rule inserted is never matched again by later rules.

#### Three fields

Every replacement has three text fields and the panel has a field mode switch. Only the active field is written into the prompt:

- **Tags** - danbooru-style tags (Illustrious)
- **Caption** - natural sentence captions (recommended for Anima)
- **Krea 2** - full natural language

Caption and Krea 2 work the same way. They exist as separate fields so one entry can hold three different replacements, so you can keep three architectures (or three styles) side by side and switch the whole extension between them with one click. A rule with an empty field writes nothing in that mode.

### Filters

Filters are conditional actions on the finished prompt: **remove**, **append** or **replace**. Each filter targets the **positive** prompt, the **negative** prompt, or **both**.

- **When these words appear:** the same trigger groups as replacements (`OR`, `AND`, `XOR`, `NOR`), plus extra condition rows, e.g. `Erza` AND `armor`.
- **Action:** `remove` strips the listed words (comma-separated), `append` adds text at the end, `replace` swaps `find` for your text.
- **Scope:** filters are global or per character, like replacements.

Replacements and filters share the same trigger system and scopes, so you can mix them: a replacement renames a character and a filter removes a tag only when that character is in the prompt.

### Character Prompts

Add per-character style instructions, tag lists, or generation rules that only apply to specific character cards.

### Global Manager

Click **Global replacements manager** to open the folder/category organizer. Create categories (e.g., "Cartoon", "Video Games") and folders (e.g., "Winx Club", "Nier Automata") to keep things tidy.

### AI Edit

Click **AI replacement editor** next to **Global replacements manager** to have one of your connection profiles edit the current character's replacements.

- **Scope:** only enabled replacements of the current card are sent to the AI. Disabled entries, global rules, and other cards are never visible or modified.
- **Field modes:** Tags only, Caption only, Krea 2 only, or all three at once. In a single-field mode, any other field returned by the AI is discarded.
- **Ultimate control** (on by default): allows the AI to edit trigger groups (`OR`, `AND`, `XOR`, `NOR`, `CHILD`), replace mode, short tag, priority, names, and parent/child links. A child is created by setting `"parent": "Erza"` on a rule. Disable it for plain text edits.
- **Create / delete flags:** creations and deletions are ignored unless allowed in the request, e.g. `--create Erza` (also allows new children of Erza), `--create *`, `--remove Juvia`.
- **Preview:** every change is shown as old/new before **Apply**. Invalid or disallowed operations are listed as ignored, and invalid JSON applies nothing.
- **Request presets (overlay):** the request box is always yours to type in. A preset is just a block of text put *in front of* whatever you type (like a prompt injection). Pick one from the dropdown or leave "No preset". `{{card}}` = the character name, `{{list}}` = this card's rules. Edit them under **Edit presets** (Save / New / Delete).

Example request:
```
Create Erza's 5 main armor sets as child replacements of Erza. Each should replace "armor" when her matching weapon is in the prompt. --create Erza
```

### Direct Backends (optional)

Images use your Lumiverse image connection by default. If you want, turn on **Direct generation** to connect the extension straight to your own server instead:

<img width="995" height="185" alt="image" src="https://github.com/user-attachments/assets/1187b18c-3427-4292-8a3a-8fa521fb49c5" />


- **Forge Neo / A1111** - switches the checkpoint, VAE and sampler for the preset
- **ComfyUI** - runs your own API-format workflow
- **FakeForgNeo** - a testing provider for dev purposes
<img width="1089" height="1129" alt="image" src="https://github.com/user-attachments/assets/4bc2ce50-86d2-4124-8e2f-e38226792251" />


Each preset holds one connection and its settings, so you can keep a few (an Anima one, a Krea one...) and switch between them quickly.

In a ComfyUI workflow the tokens `%prompt%`, `%negative%`, `%width%`, `%height%`, `%rotation%`, `%steps%`, `%cfg%`, `%sampler%`, `%scheduler%`, `%model%`, `%vae%` and `%seed%` are replaced before sending. Any other `%token%` is a custom value: click it in the panel, give it a value, and it is saved with the preset. A workflow that uses none of them is sent as you wrote it.

SillyTavern data port: if you also used the original SillyTavern version I made first, your data can be imported here per card or all at once.

## License

MIT
