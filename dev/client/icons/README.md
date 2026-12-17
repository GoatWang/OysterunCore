# Shared icons

`refresh-icon.mjs`: Material Icons `refresh` (P405, Owner design C), copied from
https://raw.githubusercontent.com/google/material-design-icons/master/src/navigation/refresh/materialicons/24px.svg
(24 x 24 viewBox; the empty `M0 0h24v24H0z` bounding path is dropped). License: Apache-2.0, kept verbatim in
`LICENSE-material-icons` (https://raw.githubusercontent.com/google/material-design-icons/master/LICENSE). No package
dependency added. Every use draws it with `fill="currentColor" stroke="none"` inside the button's existing icon size.
Users: the dashboard (`dev/client/web/src/index.template.html`, inlined by `build-index.mjs`) and web chat
(`OysterunSessionSwitcher.tsx`, `OysterunNotice.tsx`, `RoomInput.tsx`).
