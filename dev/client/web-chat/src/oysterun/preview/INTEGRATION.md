# Preview integration contract

This directory is the C-owned P273 Preview extraction. It is intentionally not registered in the shared Chat router in this commit.

The A-owned container supplies `OysterunPreviewRoute` from `/app/sessions/:sessionId/file-preview?path&mode&return_path` or standalone `/app/file-preview`. It also supplies authenticated Host request, navigation/return, clipboard, Markdown rendering and Chat insert-path adapters. The component does not import the shared Host client, router, Room header/timeline or Dashboard template.

`request.read` maps the Host `/dev/file` payload into the exported response type. `readFullText`, `save`, `download` and `resolveAssetUrl` wrap the existing authenticated `/dev/file-text`, `PUT /dev/file`, `/dev/file-download` and local asset route. The container owns auth retry and Managed/Direct transport selection.

`navigation.replaceMode` replaces only the Preview mode route. `returnToSource` honors the validated `returnPath`; `insertPath` returns to the exact Chat Session and preserves its composer. A remains the sole history owner. The observed baseline resets a non-bottom Chat scroll position to bottom after Preview return; changing that behavior requires A's shared state contract and candidate HP.

`renderer.renderMarkdown` must preserve the legacy renderer's image asset root, link annotations, path disclosure behavior and link targets. HTML remains an iframe with `sandbox="allow-scripts allow-forms allow-modals allow-popups"` and `referrerPolicy="no-referrer"`. Arbitrary Website HTML must never use this surface.

Integration must retain the baseline action labels, mode availability, 50 MiB download limit, save/cancel behavior, search wrap/case/no-match behavior, responsive dimensions and existing defects called out in C evidence. Candidate browser comparison is unexecuted until A wires this package.

The reviewed C component candidate is `2d64f0df51a623265ad48ac5a86350dca5d32818`. Its mounted component suite covers mode normalization; edit, cancel and current-route save errors; search wrapping, case sensitivity and no-match behavior; latest route navigation and insert context; request-adapter identity changes; and route/lifetime fencing for truncated Edit and Save operations. A must wire this candidate through the shared router and adapters before claiming candidate browser HP.

The retained baseline Website popup/opener sequence timed out. A direct Profile confirmation is not evidence that the original popup returned to its opener. The integration/candidate HP must keep that gap explicit. It must also compare the retained baseline finding that Preview return resets a non-bottom Chat position to the bottom; the C candidate does not change or claim ownership of that shared-state behavior.
