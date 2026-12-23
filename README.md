# Infinite Scroll for Stash

A [Stash](https://github.com/stashapp/stash) UI plugin that replaces page buttons with infinite scrolling in every list: scenes, images, galleries, performers, studios, tags, groups and markers, in Grid, List, Wall and Tagger views. It also works in the lists on performer, studio, tag, group and gallery pages.

<picture>
  <source type="image/avif" srcset="https://raw.githubusercontent.com/RyanAtNight/StashInfiniteScroll/main/docs/demo.avif">
  <img src="docs/demo.gif" alt="Scrolling the scene Wall: 168 scenes load in batches of 14 while every preview keeps playing, the page buttons follow along, then back to top">
</picture>

<sub>Demo library: clips from Blender Studio's open movies Big Buck Bunny, Elephants Dream and Tears of Steel (© Blender Foundation, CC BY 3.0, Elephants Dream CC BY 2.5; [studio.blender.org/films](https://studio.blender.org/films/)). Played at 1.4× speed.</sub>

## Compatibility

| Stash version | Status |
|---|---|
| v0.32.0 | Tested |
| Development build v0.32.0-12-g987c211c | Tested |
| v0.31.1 | Tested |
| v0.30 and older | Not tested |

Tested on 2026-11-02 in a fresh Stash install with no other plugins, driving a real browser through 32 checks: every list type and view loads all its items without duplicates, the header stays usable, going back and reloading keep your place, old links, Select all, sorting, the lightbox, off-screen placeholders, phone width and the settings. Version 1.1.3 was re-checked on 2026-11-13 on v0.31.1 and v0.32.0, also next to stand-in plugins that patch the same cards and lists the way Hover Cards and Stash's plugin examples do. Version 1.1.4 (smoother scrolling) was checked on 2026-11-14 on both versions (37 checks), next to the same stand-ins, and its scrolling was measured with and without the 21 other plugins one user runs. Version 1.1.5 (load-ahead distance in percent, and keeping your place when a scan finishes) was checked the same way on 2026-11-14 (45 checks). Version 1.1.6 (no crash next to Stash TV) was checked on 2026-11-22 on v0.31.1, v0.32.0 and development build v0.32.0-12-g987c211c, next to a stand-in that wraps lists the way Stash TV does, and on the development build next to Stash TV 2.37.0 itself in Chrome and Firefox. Version 1.1.7 (the last row of a grid stays left-aligned, so cards no longer slide sideways as more load; a setting since 1.1.8) was checked on 2026-12-15 on v0.31.1 in a Scenes grid, next to about 30 other plugins. Version 1.1.8 (grids centred again by default; left-aligned grids became the "Keep cards in their columns" setting, which keeps a list that fits on one row centred) was checked on 2026-12-23 on v0.31.1 and development build v0.32.0-1-g944dd694 (47 checks), next to the stand-ins and in the stress test. The plugin has no dependencies and doesn't need any other plugin.

If a Stash update removes something the plugin relies on, that part switches itself off and Stash's normal pages are used, so the worst case is ordinary pagination rather than a broken page.

## Install

### From inside Stash (recommended)

1. In Stash, open **Settings → Plugins**, scroll to **Available Plugins** and click **Add Source**.
2. Enter any name (for example `Infinite Scroll`) and this URL, then confirm:
   ```
   https://ryanatnight.github.io/StashInfiniteScroll/main/index.yml
   ```
3. Expand the new source, tick **Infinite Scroll** and click **Install**.
4. Reload the browser tab.

Updates then show up under **Installed Plugins → Check for Updates**, and you can uninstall from there too.

### By hand

1. Download this repository: **Code → Download ZIP** above, then unzip it (or `git clone` it).
2. Copy the `InfiniteScroll` folder into your Stash plugins folder. Its location is shown in Stash under **Settings → System → Plugins Path** (by default a `plugins` folder next to your `config.yml`).
3. In Stash, open **Settings → Plugins** and click **Reload plugins**. "Infinite Scroll" appears in the list.
4. Reload the browser tab.

To update, replace the folder with the new one and repeat steps 3 and 4. To uninstall, delete the folder, reload plugins and reload the tab.

## What it does

- **Loads items in small batches of 14 before you reach the bottom.** The batch size is fixed and the per-page dropdown is hidden. 14 was picked by benchmarking scrolling at a fast human pace with previews playing: smaller batches fell behind, larger ones stuttered as they arrived.
- **Loads further ahead the faster you scroll.** It always keeps at least 1.5 screens loaded below the view (configurable), more when you scroll fast, and fetches up to 4 batches at once when one at a time can't keep up.
- **Keeps your place.** The page number in the address bar follows the page you're looking at.
  - Going back from a scene returns you to the same item, with everything you had loaded.
  - Reloading or opening a copied link starts at that page, with a **Load earlier results** button at the top. Scrolling up also loads the earlier pages, without the view jumping.
  - A link from before the plugin (or with another page size) is converted to batches of 14 at the same position. A link past the end of the list opens at the last results.
- **The list header stays pinned.** The toolbar, filter tags, page buttons and result count stay at the top while the list scrolls under them. On performer, studio, tag and group pages they sit below the page's name bar. Nothing moves or changes size; they just stop scrolling. Behind them the background is see-through, and clicks on empty parts reach the cards underneath. The selection indicator ("✕ 3 ☑") is a solid blue pill so it stays readable.
- **Cards can stay in their columns (optional).** Grids are centred, as in Stash, so the last, part-filled row sits in the middle and its cards slide sideways each time a batch fills it in. Turn on **Keep cards in their columns** to left-align grids instead: cards then line up with the columns above and never move once placed. Full rows sit slightly further left than in Stash (the few pixels Stash leaves spare in each row are all on the right), and a list that fits on one row (a filter with only a few results) stays centred.
- **The page buttons show the page in view.** Pages are batches of 14. Clicking a page that's already loaded scrolls to it; any other page loads fresh from there. The bottom pagination is hidden.
- **The count shows the total** (for example "18,397"), not a page range.
- **A back-to-top button** appears at the bottom right once you've scrolled past the first screen. It keeps everything loaded.
- **The sidebar toggle is solid and always on top.** Stash draws it half-transparent, and a hovered card raised by another plugin, or a Wall view checkbox, could cover it, so a click opened a scene instead of toggling the sidebar.
- **Changing the filter, sort or search** starts a fresh list from the top.
- **Random sort stays stable**: every batch uses the same random seed.

### Keeping the data right

- **Items added or removed while you scroll** (deleting, or tagging scenes out of a "missing StashDB ID" filter) shift every later batch. When the total count changes, the plugin re-fetches everything loaded, in as few requests as possible, so nothing is skipped or shown twice. Your scroll position is kept.
- **After a library scan**, Stash clears its data cache. The missing batches are fetched again automatically, and until they're back the list keeps showing what it had, so the view stays where it was. The same happens after opening a scene, which leaves Stash's cached copy of the list incomplete.
- **A failed load** shows a Retry link and is also retried automatically after 5 seconds. A once-a-second check makes sure loading can't silently stop, including the rare case where the list doesn't pick up the last batch that arrived.

### Stash features that keep working

- **Selection:** "Select all", shift-click ranges and bulk edit/delete cover every loaded item. The Grid placeholders described below don't affect this.
- **Play queue:** clicking a scene builds the queue from the right position, whichever page is in view.
- **Image lightbox:** it steps through all loaded images and loads more before you reach the end.
- **Tagger:** "Scrape All" asks for confirmation when more than 40 scenes are loaded, since it sends a request per scene.

### Staying fast

- **Grid cards** far off-screen (more than 3 screens away) are swapped for empty boxes of the same size. With 700 scenes loaded, about 100 cards are actually rendered. The tagger is never affected, so its search results and matches are kept.
- **Cards are drawn a few per frame**, nearest to the screen first, within about 8 ms a frame, instead of all at once in one long frame. That goes for cards coming back into range and for the cards of a new batch, which start as empty boxes the size of their neighbours.
- **A new batch doesn't redraw the cards already there.** Stash re-renders the whole list when more arrives; cards whose own data hasn't changed keep what they show and catch up once scrolling pauses, or just before a click or key press.
- **Batches that land together are added together.** When fast scrolling has several loading at once, they cost one list update instead of one each.
- **Card pictures load four at a time**, those on screen first. A browser opens about 6 connections to Stash, and pictures that are slow to arrive (thumbnails Stash still has to make, a slow or sleeping disk) used to fill all of them, leaving the request for the next batch waiting in line. The picture of a card you've scrolled far past before its turn is never asked for.
- **Previews wait while you scroll fast.** "Fast" is more than one screen height a second, so it means the same thing at every zoom level. Previews you fly past are never downloaded and don't hold up loading (browsers only open about 6 connections to Stash at once); about 0.15 s after you slow down, the ones on screen start playing.
- **Only on-screen preview videos play.** In Wall view, videos within half a screen stay loaded but paused, so they resume instantly when scrolled back into view; those further away are unloaded. Card previews that have played are unloaded when they move away and reload only when played again.
- **The address bar** is updated without telling Stash's router. Otherwise Stash would treat each new page as a filter change and redo work for every loaded item.

## Settings

Under **Settings → Plugins → Infinite Scroll**:

| Setting | Default | |
|---|---|---|
| Disable in Grid / List / Wall / Tagger view | off | Use normal pages in that view. |
| Disable on detail pages | off | Use normal pages for lists inside performer, studio, tag, group and gallery pages. |
| Hide the page jumper | off | Hide the page buttons above the list. |
| Don't pin the list header | off | Let the toolbar, filter tags, page buttons and count scroll away. |
| Keep cards in their columns | off | Left-align grids so the last row lines up with the columns above and its cards don't slide sideways as more load. A list that fits on one row stays centred. |
| Keep every card mounted | off | Turn off the Grid placeholders. |
| Load-ahead distance (% of a screen) | 150 | The least that's kept loaded below the view, in percent of the screen's height (150 is one and a half screens, 800 the most); fast scrolling loads further. Until 1.1.4 this was set in screens; a value saved then still counts until you set this one. |
| Tagger confirmation threshold | 40 | When "Scrape All" asks first. |

Settings take effect when you next open a page.

## Known limitations

- **Arrow-key page shortcuts** (← / →) step from the page you arrived on, not the page in view. Use the page buttons instead.
- **The lightbox counter on v0.31.1** counts loaded images (for example "31 / 42") rather than all results. v0.32.0 shows the full total.
- **Browser find (Ctrl+F)** only finds text in rendered cards. Off-screen Grid cards are placeholders.
- **Where the plugin is switched off** for a view, that view keeps the 14-per-page setting until you change it.
- **For other plugins' authors:** inside an infinite list, a card far off-screen is swapped for an empty box while your card patch's hooks stay mounted, so an effect that holds on to the card's DOM should re-check its ref.

## Troubleshooting

- **Nothing changed after installing:** check that "Infinite Scroll" is listed under Settings → Plugins, then reload the browser tab with Ctrl+Shift+R so it isn't using a cached copy of Stash's page.
- **One view or page still has page buttons:** check the Disable settings above.
- **Something looks wrong:** open the browser console (F12). Messages from the plugin start with `[InfiniteScroll]`; a line saying "plugin disabled" means your Stash version lacks something it needs. `window.InfiniteScrollDebug` shows its state.

Please [open an issue](https://github.com/RyanAtNight/StashInfiniteScroll/issues) with your Stash version, the page's address (without anything private), and what you expected to see.

## How it works

Stash's lists render whatever their GraphQL query returns. The plugin adds a read policy to the Apollo cache for the `find*` fields. For a list it is tracking, reading any loaded page returns every loaded page, merged and de-duplicated. Stash's own list components then render all of them, which is why every view and feature keeps working unchanged.

The plugin also patches:

- **The list renderers** (`SceneList`, `ImageList`, …): the loading markers, position tracking and the queue and lightbox fixes. These are "before" and "after" patches, like the cards', so another plugin's "instead" patch on the same list (Stash TV has one on `SceneList`) runs as it would without this plugin.
- **The card components:** the off-screen placeholders, and the order their pictures load in (a picture waiting for its turn has its `src` held back).
- **`Pagination` and `PaginationIndex`:** the page buttons and the counter.
- **`HTMLMediaElement.play`**, only for videos inside an infinite list, and only while scrolling fast: holding previews back.
