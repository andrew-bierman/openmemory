/** A `TagPicker` field that holds a tag not yet chosen. */
const TAG_DRAFT = "[data-tag-draft]:not(:placeholder-shown)";

/**
 * Leaving the field turns a typed tag into a chosen one and moves what is below
 * it, so a pressed button would slip from under the pointer and lose the click.
 * Safari also focuses no button on a press, which would take half a tag as
 * finished. So the field keeps its focus while something in the form is pressed.
 */
export function keepTagDraftFocus(event: MouseEvent) {
  if (
    document.activeElement?.matches(TAG_DRAFT) &&
    event.target instanceof Element &&
    event.target.closest("button, label, [type=checkbox]")
  ) {
    event.preventDefault();
  }
}

/** Takes a tag typed without Enter. The submit that follows a click sees it. */
export function finishTagDraft() {
  const field = document.activeElement;
  if (field instanceof HTMLElement && field.matches(TAG_DRAFT)) {
    field.blur();
  }
}
