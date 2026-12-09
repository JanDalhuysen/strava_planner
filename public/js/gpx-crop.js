/* Crop the original XML rather than rebuilding points, preserving sensor extensions. */
window.GpxCrop = (() => {
  function elements(doc, name) {
    return Array.from(doc.getElementsByTagNameNS(doc.documentElement.namespaceURI || "", name));
  }

  function points(doc) {
    const ns = doc.documentElement.namespaceURI;
    return [
      ["trkseg", "trkpt"],
      ["rte", "rtept"],
    ].flatMap(([container, child]) => elements(doc, container).flatMap((section) => Array.from(section.children).filter((el) => el.namespaceURI === ns && el.localName === child)));
  }

  function pointTime(element) {
    const time = Array.from(element?.children || []).find((node) => node.localName === "time" && node.namespaceURI === element.namespaceURI);
    return Date.parse(time?.textContent.trim() || "");
  }

  function crop(doc, start, end) {
    const result = doc.cloneNode(true);
    const all = points(result);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= all.length || end <= start) {
      throw new Error("Choose a start before the finish, keeping at least two points.");
    }
    all.forEach((point, i) => {
      if (i < start || i > end) point.remove();
    });
    const ns = result.documentElement.namespaceURI;
    const hasChild = (el, name) => Array.from(el.children).some((child) => child.namespaceURI === ns && child.localName === name);
    for (const [container, child] of [
      ["trkseg", "trkpt"],
      ["trk", "trkseg"],
      ["rte", "rtept"],
    ]) {
      for (const el of elements(result, container)) if (!hasChild(el, child)) el.remove();
    }
    // Existing bounds describe the full file and become misleading after cropping.
    for (const bounds of elements(result, "bounds")) {
      if (bounds.parentElement === result.documentElement || bounds.parentElement?.localName === "metadata") bounds.remove();
    }
    const firstTime = Array.from(all[start].children).find((el) => el.namespaceURI === ns && el.localName === "time");
    for (const metadata of elements(result, "metadata")) {
      const time = Array.from(metadata.children).find((el) => el.namespaceURI === ns && el.localName === "time");
      if (time && firstTime) time.textContent = firstTime.textContent;
      else if (time) time.remove();
    }
    return new XMLSerializer().serializeToString(result);
  }

  return { points, crop, pointTime };
})();
