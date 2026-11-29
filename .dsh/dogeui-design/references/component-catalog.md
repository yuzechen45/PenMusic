# DogeUI Component Catalog

## Shared Components (present in all three projects)

### ButtonColumn
- **File**: `src/components/button-column.vue`
- **Purpose**: Fixed-width left sidebar container for vertically arranged icon buttons.
- **Props**: none
- **Slots**: default (icon buttons)
- **Style**: `min-width: 33vh; height: 100vh; padding: 7vh 12vh 0 5vh; flex-direction: column; justify-content: space-between`

### IconButton
- **File**: `src/components/icon-button.vue`
- **Purpose**: Square icon button with optional colored background.
- **Props**: `icon` (String, required), `color` (String, default: `'#1a1b1f'`)
- **Events**: `click`
- **Style**: `22vh ? 22vh; border-radius: 7vh; icon at 60% size; :active opacity 0.6`

### InfoCard
- **File**: `src/components/info-card.vue`
- **Purpose**: Key-value info display card with label on left and value on right.
- **Props**: `item` (String, required), `value` (String, required)
- **Style**: `width: 80%; padding: 8vh 12vh; border-radius: 8vh; flex-direction: row; background-color: @primary; item-text color: @on-primary; value-text color: @neutral`

### Toast
- **File**: `src/components/toast.vue`
- **Purpose**: Global toast notification triggered via `$falcon.trigger('toast', { text: 'message' })`.
- **Props**: none
- **Events**: listens to global `'toast'` event

---

## Shared Components (comic + reader only)

### FileCard
- **File**: `src/components/file-card.vue`
- **Purpose**: File/folder list entry with icon, name, and optional size.
- **Props**: `node` (Object, required)
- **Events**: `click`
- **Style**: `min-height: 30vh; border-radius: 6vh; padding: 3vh 7vh; background-color: @neutral; :active opacity 0.6`
- **Variants**: Comic version uses `folder.png`/`images.png`/`image.png` icons with size display; reader version uses `folder-icon.png`/`file-icon.png`.

### HistoryCard
- **File**: `src/components/history-card.vue`
- **Purpose**: Recent reading history entry with name and time.
- **Props**: `name` (String, required), `time` (String, required)
- **Events**: `click`
- **Style**: `min-height: 30vh; border-radius: 6vh; padding: 3vh 10vh; flex-direction: row; background-color: @neutral; :active opacity 0.6`

### SettingCard
- **File**: `src/components/setting-card.vue`
- **Purpose**: Settings item with title, description, and a slot for the control.
- **Props**: `item` (String, required), `desc` (String, required)
- **Slots**: default (control component, e.g., Toggle)
- **Style**: `padding: 8vh; border-radius: 8vh; flex-direction: row; align-items: center; justify-content: space-between; background-color: @neutral`

### Toggle
- **File**: `src/components/toggle.vue`
- **Purpose**: Material-style toggle switch.
- **Props**: `defaultValue` (Boolean, default: false)
- **Events**: `click` (emits the new checked state)
- **Style**: `32vh ? 18vh; track 12vh height with border-radius 6vh; thumb 16vh with border-radius 100vh; transitions 0.15s ease-in-out`

### SeekbarCard
- **File**: `src/components/seekbar-card.vue`
- **Purpose**: Slider control card with label, value display, and seekbar.
- **Props**: `text` (String, required), `min` (Number, default: 0), `max` (Number, default: 100), `step` (Number, default: 1), `value` (Number, default: 0), `scale` (Number, default: 1)
- **Events**: `change`, `changing`
- **Style**: `padding: 8vh; border-radius: 8vh; background-color: @neutral; title 10vh color @on-neutral; value 9vh color @outline`

### Drawer
- **File**: `src/components/drawer.vue`
- **Purpose**: Right-side sliding drawer panel with mask overlay.
- **Props**: none
- **Slots**: default (drawer content)
- **Events**: listens to global `'drawer'` event (`{ show: true/false }`)
- **Style**: `75vw width; 100vh height; background-color: @surface; transform: translateX(100%) -> translateX(0); transition 0.3s ease-in-out; mask rgba(0,0,0,0.4)`

### PageTurningButton
- **File**: `src/components/page-turning-button.vue`
- **Purpose**: Previous/next page or chapter navigation button.
- **Props**: `text` (String, required), `icon` (String, required)
- **Events**: `click`
- **Style**: `height: 24vh; border-radius: 8vh; flex-direction: row; background-color: @neutral; icon 15vh; text 10vh color @on-neutral; :active opacity 0.6`

---

## Calculator-Specific Components

### Button (calculator key)
- **File**: `src/components/button.vue`
- **Purpose**: Calculator keyboard button with two-color background+text.
- **Props**: `text` (String, required), `expr` (Object, required), `color` (Array, required -- `[backgroundColor, textColor]`)
- **Events**: `click`
- **Style**: `flex: 1; margin: 1.5vh; border-radius: 5vh; :active opacity 0.6; text font-size 9vh`

### Key color scheme (calculator)
- `ng` (number): `["#333537", "#e3e3e3"]` -- dark gray bg, light text
- `sb` (function): `["#004a77", "#c2e7ff"]` -- blue bg, light blue text
- `db` (danger): `["#0842a0", "#d3e3fd"]` -- darker blue bg, light blue text
- `lg` (equals): `["#6dd58c", "#0a3818"]` -- green bg, dark green text

---

## Comic-Specific Components

### ComicCard
- **File**: `src/components/comic-card.vue`
- **Purpose**: Comic cover thumbnail. Auto-extracts first image from folder or uses file path directly.
- **Props**: `node` (Object, required)
- **Events**: `click`
- **Style**: `border-radius: 6vh; :active opacity 0.6`

### IndexButton
- **File**: `src/components/index-button.vue`
- **Purpose**: Horizontal icon+text button for home page navigation.
- **Props**: `text` (String, required), `icon` (String, required)
- **Events**: `click`
- **Style**: `height: 30vh; border-radius: 6vh; padding: 3vh 7vh; flex-direction: row; background-color: @neutral; icon 15vh; text 10vh`

---

## Reader-Specific Components

### MainButton
- **File**: `src/components/main-button.vue`
- **Purpose**: Large vertical icon+text button that fills its flex container.
- **Props**: `text` (String, required), `icon` (String, required), `color` (Array, required -- `[backgroundColor, textColor]`)
- **Events**: `click`
- **Style**: `border-radius: 12vh; justify-content: center; align-items: center; icon occupies 40% height; text 9.5vh; :active opacity 0.6`

### MenuCard
- **File**: `src/components/menu-card.vue`
- **Purpose**: Chapter menu item with active state highlighting.
- **Props**: `text` (String, required), `active` (Boolean, default: false)
- **Events**: `click`
- **Style**: `padding: 6vh 8vh; border-radius: 8vh; background-color: @neutral; active background-color: @primary; text 10vh color @on-neutral`
