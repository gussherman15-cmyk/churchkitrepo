# Screen layouts and live counting

ChurchKit 0.5.0 adds a visual editor for its audience screens. The examples below use sample content.

![ChurchKit screen layout editor](screenshots/layout-editor.png)

Open **Layouts** in the sidebar. Choose **Results**, **Counting** or **Scripture**, then select an object on the canvas or in the object list. Drag to move it, use its handles to resize it, or enter precise values in the inspector. Add text, dynamic text, an image, a rectangle or results bars from the toolbar.

The inspector controls fonts, colours, alignment, position, size, opacity and visibility. Results bars also have separate colours for names, totals, secondary text, the track, and bars below/above the passing threshold. Use one or two columns and choose up to 14 candidates per page. The default is two columns of seven. To update an existing saved design, select **Results → Results bars**, set **Candidates per page** to **14**, then choose **Save layout**.

Your edits remain a private preview until **Save layout**. Unsaved drafts are saved separately and restored after closing, restarting or updating. Undo/redo and JSON import/export are available; imported layouts remain private until saved. PNG, JPEG and WebP images are embedded in the design.

## Live VoteCue controls

Enter the session title, attendance and candidates in VoteCue. Press **Show counting** to show the saved tally, then use **+1**, **−1** or an exact count. The audience bars and totals update automatically. Bar lengths represent the percentage of members present, so adding a vote also grows the leading candidate's bar.

![ChurchKit live election output](screenshots/live-results.png)

Press **Hide counting** to show the Counting layout without candidate names or totals. You can continue counting privately. An invalid live tally is saved for correction and hides counting; show it again after fixing the count.

## Into ProPresenter

On the same PC, add a **Web page fill** to a ProPresenter slide using:

```text
http://127.0.0.1:47821/output
```

Keep ChurchKit open and show that slide. ChurchKit's saved layout and animated updates are rendered through the page. ProPresenter's own Message themes remain separate. You can also use **Export PNG slides** for a static copy of the displayed design.

In VerseCue, **Show on audience screen** displays a selected verse through the saved Scripture layout. **Hide scripture** clears only scripture output. These controls do not enable automatic projection.

The editor and server were exercised in Chromium, and release packaging runs on Windows. The actual ProPresenter installation and physical displays still need an on-site check.
