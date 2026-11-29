---
name: dogeui-design
description: Use when building or modifying HaaS UI / Falcon framework mini-apps in the DogeUI ecosystem. Covers the shared design system (Material You color tokens, vh-based layout, card-based UI, ButtonColumn + scroller pattern), component catalog, and conventions observed across doge-calculator, doge-comic, and doge-reader. Do not use for general Vue.js or web development unrelated to the Falcon framework.
metadata:
  short-description: DogeUI design system for Falcon/HaaS UI mini-apps.
---

# DogeUI Design System

Use this skill when building or modifying apps in the DogeUI monorepo, which uses the **HaaS UI / Falcon framework** (a lightweight IoT mini-app framework from Alibaba Cloud) with Vue.js 2.6 syntax and Less styling.

## Framework Basics

- The Falcon framework provides a W3C-standard subset of HTML tags: `div`, `text`, `image`, `scroller`, `richtext`, `seekbar`, `input`, `textarea`, `slider`, `canvas`, `lottie`, `qrcode`, `modal`, `latex`, `image-frame`.
- All views are single `.vue` files (no separate template/script/style split).
- The `$falcon` global provides env info (`deviceWidth`, `deviceHeight`), navigation (`navTo`, `finish`), events (`on`, `off`, `trigger`), and lifecycle hooks.
- CSS uses a subset of standard CSS properties with Flexbox, box-shadow, transform, transition, linear-gradient, and CSS animations.
- All dimensions use `vh` (viewport height percentage) for multi-resolution adaptation.

## Color System

Two color schemes exist in the repo. **Use the nine-token scheme for new apps** (it is the standard for comic and reader).

### Standard Scheme (doge-comic, doge-reader)

```less
@primary: #004a77;       // Deep blue -- interactive emphasis
@on-primary: #c2e7ff;    // Light blue -- text on primary
@neutral: #1a1b1f;       // Near-black -- card backgrounds
@on-neutral: #e3e3e3;    // Light gray -- text on neutral
@secondary: #7a0f1c;     // Deep red -- warning/auxiliary
@on-secondary: #ffd6db;  // Light pink -- text on secondary
@link: #0842a0;          // Link blue
@surface: #080a0c;       // Pure near-black -- page background
@outline: #8e918f;       // Gray -- secondary text, outlines
```

### Minimal Scheme (doge-calculator)

```less
@on-primary: #e3e3e3;
@primary: #1a1b1f;
@link: #0842a0;
@neutral: #8e918f;
```

## Layout Pattern

Every screen follows this structure:

```html
<div class="container">  <!-- 100vw x 100vh, flex-direction: row -->
  <ButtonColumn>          <!-- Fixed 33vh width sidebar -->
    <IconButton icon="back" @click="back" />
    <!-- more icon buttons -->
  </ButtonColumn>
  <scroller style="flex: 1;" over-scroll="50px" over-fling="50px">
    <text class="title">Page Title</text>
    <!-- card-based content -->
  </scroller>
</div>
```

Key layout rules:
- `ButtonColumn` is always `min-width: 33vh; height: 100vh` with padding `7vh 12vh 0 5vh`.
- Content area is `flex: 1` inside a `scroller` with `over-scroll="50px" over-fling="50px"`.
- Page title uses `.title` class: `margin-top: 10vh; margin-bottom: 8vh; font-size: 12vh; color: @outline`.
- Loading states use `.loading` class: `font-size: 12vh; text-align: center; color: @outline`.

## Component Catalog

See `references/component-catalog.md` for the full list of reusable components across all three projects.

### When to reuse vs. create

- **Always reuse**: `ButtonColumn`, `IconButton`, `InfoCard`, `Toast`, `Drawer`, `SettingCard`, `Toggle`, `SeekbarCard`, `PageTurningButton`, `FileCard`, `HistoryCard`.
- **Create project-specific**: domain-specific cards (e.g., `ComicCard`, `MenuCard`), main action buttons (e.g., `MainButton`, `IndexButton`).

## Component Conventions

- **Press feedback**: All clickable elements MUST have `:active { opacity: 0.6; }`.
- **Card border-radius**: Use `6vh` for list cards, `8vh` for setting/info cards.
- **IconButton**: Always `22vh` square, `border-radius: 7vh`, icon at `60%` of button size.
- **Toggle**: Always `32vh x 18vh`, track `12vh` height with `border-radius: 6vh`, thumb `16vh` with `border-radius: 100vh`.
- **Storage**: Use the `Storage` utility class (wraps KV storage). Save progress in `onHide()`, load in `created()` or `onShow()`.

## Navigation

- Forward: `$falcon.navTo('pageName', { key: value })` -- page names match keys in `app.json`.
- Back: `this.$page.finish()`.
- Physical back key: In reader pages, intercept with `$page.$npage.on("backpressed", handler)` and `setSupportBack(false)`.

## File Structure

Each app follows this structure:

```
src/
??? app.js              // App entry, sets BasePage
??? app.json            // Page registry
??? base-page.js        // Shared page base class (lifecycle, events, timers)
??? assets/             // PNG icons (back, info, setting, home, etc.)
??? components/         // Reusable .vue components
??? pages/              // One folder per page, each with a .vue file
?   ??? index/
?   ??? info/
?   ??? license/
?   ??? setting/
?   ??? filemanager/
?   ??? reader/
?   ??? ...
??? styles/
?   ??? md-color.less   // Color token definitions
?   ??? common.less     // Shared classes (.container, .title, .loading, .link)
??? utils/              // Business logic modules
```

## New App Checklist

1. Copy `md-color.less` and `common.less` from an existing app.
2. Copy shared components: `ButtonColumn`, `IconButton`, `InfoCard`, `Toast`, `Drawer`, `SettingCard`, `Toggle`.
3. Copy `base-page.js` and `app.js` (update only the app class name).
4. Define pages in `app.json`.
5. Use the standard layout pattern (ButtonColumn + scroller) for every page.
6. Use the standard color tokens -- never hardcode colors.
7. Test with `:active { opacity: 0.6 }` on all interactive elements.
