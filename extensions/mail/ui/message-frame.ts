function contentHeight(doc: Document) {
  const { body, documentElement } = doc;
  const margin = parseFloat(getComputedStyle(body).marginBottom) || 0;
  // The document's scrollHeight is at least the viewport height, even after a quote closes.
  return Math.ceil(
    Math.max(documentElement.offsetHeight, body.offsetTop + body.scrollHeight + margin),
  );
}

export function createMessageFrameFit(iframe: HTMLIFrameElement, doc: Document) {
  let settledHeight = 0;
  return () => {
    if (iframe.contentDocument !== doc || !doc.body) return;
    const height = contentHeight(doc);
    if (height <= 0 || height === settledHeight) return;

    // A height media query can change the body as we resize it. Allow one correction
    // for overflow, then remember the resulting layout so our own resize can't feed
    // back through ResizeObserver forever (e.g. 100vh plus padding).
    iframe.style.height = height + "px";
    settledHeight = contentHeight(doc);
    if (settledHeight > height) {
      iframe.style.height = settledHeight + "px";
      settledHeight = contentHeight(doc);
    }
  };
}
