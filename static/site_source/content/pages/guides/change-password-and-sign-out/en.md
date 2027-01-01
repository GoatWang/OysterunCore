---
title: Change your password and sign out
description: How do I change the Host password or sign out of one browser or App?
section: guides
group: your-host
order: 10
features: [host-password, sign-out]
sources:
  - dev/client/web-chat/src/oysterun/surfaces/shared/sharedHostMenu.ts
  - dev/client/web-chat/src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx
screens:
  - { screen: "Sidebar", section: "Account menu", heading: "change-password" }
  - { screen: "Sidebar", section: "Account menu", heading: "sign-out" }
product_version: 1.6.0-beta.42
updated: 2027-01-01
---

Your Host password protects password sign-in on this computer and over direct or remote connections. You can also sign in directly to your Host with **Approve with Phone App** (available when a compatible Oysterun App build is enrolled with your Host), and manage or revoke paired phones and existing authorized devices anytime under **Host Preferences → Connection → Authorized Devices**. Changing the Host password leaves your Apple or Google account link unchanged.

## Change the password {#change-password}

Changing it signs out existing browser and App connections, so have the new password ready before you continue.

1. Open the sidebar's top **☰** account menu and choose **Change Password**. On a phone, open the top-left **>|** drawer first. On a Mac, **⌘⇧P** also opens a command palette where you can choose **Change Password**.

![The sidebar top ☰ account menu open showing Change Password and Logout.](media/account-menu-change-password.webp "Click ☰ at the top-left of the sidebar to choose Change Password or Logout."){.small}

2. Enter the password you use now in **Current Password**.
3. Enter the replacement in **New Password**.
4. Enter it again in **Confirm New Password**.
5. Choose **Change Password**.

![The Change Password form.](media/change-password-form.webp "Enter the current password, then enter and confirm the new password.")

When the sign-in screen appears, use the new password wherever you sign in with a **Host password**, or sign in with **Approve with Phone App** (when a compatible Oysterun App build is enrolled with your Host). To revoke a lost phone or any existing authorized device separately, open **Host Preferences → Connection → Authorized Devices**.

Never share the password or include it in a screenshot, message, or diagnostic file.

<details>
<summary>More details</summary>

| Problem | What to do |
|---|---|
| The form rejects the current password | Confirm that you opened the intended Host and try the current password again |
| The two new values differ | Re-enter both |

</details>

## Sign out {#sign-out}

1. Open the sidebar's top **☰** account menu. On a phone, open the **>|** drawer first.
2. Choose **Logout**.

This signs out only this browser or App; it does not stop the Host or other Sessions. The sign-in screen appears when it succeeds. Sign in again using your usual method.
