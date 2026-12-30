# Optional image service for Spindle extensions · v1

Auto Image 3.4.0 exposes a text-to-image service to other extensions in the same Lumiverse account. No separate program, extra API key or Auto Image UI setting is involved. Both extensions must be enabled in the same browser tab. Your extension needs the existing `image_gen` and `chats` grants. Any extension with both grants can request generation under the account's Auto Image settings. Offer this as an explicit choice.

## Add one optional profile

Copy [auto-image.ts](auto-image.ts) into your backend sources. It has no runtime dependency on Auto Image. In an account-scoped frontend message handler, call `discover` while building your own connection picker.

```ts
import { AUTO, discover, requestAutoImage } from './auto-image'

const profiles = await spindle.imageGen.listConnections(userId)
const choices = profiles.map(({id,name}) => ({id,name}))
if (await discover(spindle)) choices.push({id:AUTO,name:'Ikarus Auto Image'})
```

Save that identifier in your own settings. For an explicit Auto Image selection, use this branch before native dispatch. Pass the authenticated user and frontend session supplied by Spindle. Use the actual chat ID so character-specific rules apply.

```ts
if (selected === AUTO) {
  const imageId = await requestAutoImage(spindle, userId, frontendSessionId, {
    chatId, prompt, negativePrompt
  })
  return { imageId }
}
```

Add this case at the start of your frontend's backend-message listener. It forwards a single-use ticket within the tab. Do not send prompts or credentials through browser events.

```ts
const ticket = (raw as {autoImageTicket?: string})?.autoImageTicket
if (ticket) {
  ctx.events.emit('ikarus_image_v1', ticket)
  return
}
```

The service applies replacements, filters, prefixes and negatives for the account and chat character. It uses the same generation queue as the panel. Direct mode uses its selected preset, resolution, rotation and workflow. Otherwise the real connection, its provider parameters and the optional model override apply. A Comfy workflow needs to consume the relevant tokens. The caller cannot override provider settings. Display the persisted result from `/api/v1/images/<encoded imageId>`. The service does not post to chat. Keep the submitted prompt if you need a request history.

## Protocol and maintenance

Version 3.4.1 advertises `bytes:true` for callers such as Ikarus Relay. When requested in the job, only that job's original image is exposed. Read `parts` numbered chunks from the result channel with suffixes `.part0`, `.part1` and so on. Concatenate in order to obtain base64. Existing ID-only consumers are unchanged. Relay 0.1.1 can export a native custom_openai connection through its existing listener. Keep Auto Image on a real upstream.

- Auto Image announces `ikarus_auto_image.image.v1` on frontend hello. Missing discovery leaves existing profiles unchanged. A missing provider after selection is an error. Avoid retrying automatically because a job may already have run.
- Reading `ikarus_auto_image.image.v1.ticket` creates a UUID bound to the authenticated caller and account. It expires in 30 seconds if unused. The caller publishes a restricted handler at `<caller>.image.v1.request.<uuid>` and forwards the ticket to its own frontend. A duplicate notification cannot restart the job.
- The Auto Image frontend forwards the ticket to its backend. The backend consumes it once, reads the protected request and posts status via `ikarus_auto_image.image.v1.result.<uuid>`. Only the originating extension can read the result. Long generation runs outside the host's ten-second RPC handler timeout. The client removes its request on completion. Auto Image removes finished status after one minute.
- The installed host exposes a separate image provider registry. Its native list and dispatcher only use that registry. Unlike TTS they do not enumerate Spindle providers. Never pass the local choice ID to native image generation. Recheck `src/image-gen/registry.ts`, `src/spindle/worker-host-image-gen-api.ts` and `src/spindle/provider-registry.ts` after host upgrades.
- Card Engine 0.4.1 is the reference consumer. Keep the client here in sync with its `src/auto-image.ts`. After building both extensions, run `bun tools/check-auto-image.ts` in the installed Card Engine repo to exercise the protocol against Lumiverse's RPC implementation with simulated transport and providers.
