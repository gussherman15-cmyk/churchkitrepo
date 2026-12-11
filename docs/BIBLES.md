# Installing Bible translations

ChurchKit keeps English KJV built in. The previous Romanian Cornilescu text is no longer bundled. Romanian speech remains available, and you can install a Romanian edition or a Bible in another language from files you are authorised to use.

Your installed Bibles stay on this computer and work offline. Removing the retired built-in Romanian edition does not delete Romanian translations you previously imported. Existing transcript history and other settings are retained.

## Install from a local file

1. Open **VerseCue → Library → Bibles**.
2. Under **Install a Bible from your files**, choose **Choose Bible files…**. JSON, USFM and USX/XML formats are supported; a USFM/USX edition can consist of several book files.
3. Keep **Use language from file** when the file supplies the correct language, or select a language. Choose **Add another language…** to enter a BCP 47 language tag, such as `es`, `fr-CA`, `ar` or `ja`.
4. Check the preview, translation name and abbreviation. If the file lacks a name, enter one.
5. Choose **Install translation**. Select that edition under **Installed Bibles** for its language.

Only the local files you choose are installed. ChurchKit does not scrape Bible websites or automatically install a translation when you change speech languages. An uninstalled language shows an empty state instead of silently substituting another language's Bible.

Use **Export** to save an imported translation with its metadata. **Remove** asks before deleting that local imported edition. **No Bible selected** deselects an edition without deleting its files.

## JSON format

**Download JSON template** supplies a starting file. A minimal edition looks like this; replace the placeholder with text you may use:

```json
{
  "format": "versecue-bible",
  "version": 1,
  "metadata": {
    "name": "My authorised Spanish edition",
    "abbreviation": "ES",
    "language": "es",
    "bookNames": {"43": "Juan"},
    "bookAliases": {"43": ["Juan", "Jn"]},
    "copyright": "The edition's copyright notice",
    "attribution": "The edition's required credit",
    "sourceUrl": "https://example.org/my-edition"
  },
  "verses": [
    {"book": 43, "chapter": 3, "verse": 16, "text": "Replace with authorised verse text."}
  ]
}
```

`book` uses numeric IDs 1–66 in the standard Protestant book order. Chapters and verses are positive numbers. Partial Bibles are supported. A book's local display name and aliases let references such as `Juan 3:16` resolve in that edition. Metadata and verse text are rendered as text, never as HTML or executable code.

Imports are bounded to 200 files, 32 MB of input, 50,000 expanded verse rows and 20,000 characters per verse. Invalid metadata, duplicate/conflicting verse entries, unsafe XML and unsupported structures produce a visible error before installation. If an active edition cannot be indexed, the previous selection is restored rather than discarding working data.

## Speech language and Bible language

Choose a Chrome speech language/dialect in VerseCue Settings. There are 103 predefined locale choices and a validated custom language-code option. These choices come from Google's published speech demo and documentation; actual service availability can vary. A service rejection identifies the selected locale and stops that recording.

Changing speech language does not download a Bible. Install the matching translation separately if you want scripture search and output in that language. Chrome's online choices do not expand the languages supported by a downloaded Parakeet model.

Automatic speech switching remains **Auto · EN / RO**. Imported editions in other languages support text search and reference matching using their supplied names/aliases with numeric chapter and verse references. The existing spoken-number and navigation grammar, and the bilingual English/Romanian projection mode, have not been generalised to every language. Single-language verse cards and projection use the selected installed translation.

## Translation rights

Importing a file does not change its copyright or grant public-display or redistribution permission. Retain the edition's notices when exporting. ChurchKit's GPL licence applies to its application code; third-party Bible texts keep their own terms.

The bundled KJV JSON conversion retains its MIT notice. The underlying KJV has a separate UK publication/distribution rights question; retaining it in the application does not settle that territorial clearance. See [LICENSING.md](../LICENSING.md).
