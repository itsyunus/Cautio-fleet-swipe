// A read-only viewer over the current selection. No recapture or changes to
// the composite, trim selection, or posting queue.
function openCameraGallery(frames, client, index = 0) {
  const get = id => document.getElementById("gallery-" + id);
  const dialog = document.getElementById("camera-gallery");
  if (!frames.length || dialog.open || document.body.classList.contains("site-locked")) return;
  const image = get("image");
  const canvas = get("canvas");
  const list = get("thumbs");
  const expand = get("expand");
  const events = new AbortController();
  const listen = (el, name, handler) => el.addEventListener(name, handler, { signal: events.signal });
  const multiple = frames.length > 1;
  get("client").textContent = client;
  get("count").textContent = frames.length;
  dialog.classList.toggle("single-frame", !multiple);
  const thumbnails = frames.map((frame, i) => {
    const button = document.createElement("button");
    button.type = "button";
    const thumb = document.createElement("img");
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.src = withApiBase(frame.image_url);
    const label = document.createElement("span");
    const channel = document.createElement("strong");
    channel.textContent = frame.channel;
    label.append(channel, document.createTextNode(frame.vehicle_number));
    button.append(thumb, label);
    listen(button, "click", () => select(i));
    return button;
  });
  list.replaceChildren(...thumbnails);

  function select(next) {
    thumbnails[index].removeAttribute("aria-current");
    index = (next + frames.length) % frames.length;
    const frame = frames[index];
    image.alt = frame.vehicle_number + " · " + frame.channel;
    image.src = withApiBase(frame.image_url);
    get("plate").textContent = frame.vehicle_number;
    get("channel").textContent = frame.channel;
    get("time").textContent = frame.captured_at || "";
    get("position").textContent = (index + 1) + " / " + frames.length;
    const selected = thumbnails[index];
    selected.setAttribute("aria-current", "true");
    // Scroll only the thumbnail list, keeping the main image in view on phones.
    const top = selected.offsetTop;
    const bottom = top + selected.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    const left = selected.offsetLeft;
    const right = left + selected.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
    if (list.contains(document.activeElement)) selected.focus({preventScroll:true});
  }

  function setExpanded(expanded) {
    dialog.classList.toggle("expanded", expanded);
    expand.setAttribute("aria-label", expanded ? "Fit image" : "Expand image");
    expand.querySelector("use").setAttribute("href", expanded ? "#fs-collapse" : "#fs-expand");
    if (!expanded) select(index);
    canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
  }
  listen(get("close"), "click", () => dialog.close());
  listen(expand, "click", () => setExpanded(!dialog.classList.contains("expanded")));
  listen(get("next"), "click", () => select(index + 1));
  listen(get("previous"), "click", () => select(index - 1));
  listen(dialog, "keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || !multiple) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      select(index + (event.key === "ArrowLeft" ? -1 : 1));
    }
  });
  let start;
  listen(image, "touchstart", e => {
    start = e.touches.length === 1 && canvas.scrollWidth <= canvas.clientWidth ? e.touches[0] : null;
  });
  listen(image, "touchend", e => {
    if (!start || !multiple) return;
    const end = e.changedTouches[0];
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) > Math.max(42, Math.abs(end.clientY - start.clientY) * 1.6)) {
      select(index + (dx < 0 ? 1 : -1));
    }
    start = null;
  });
  listen(dialog, "close", () => {
    events.abort();
    list.replaceChildren();
    image.removeAttribute("src");
    image.alt = "";
    for (const id of ["plate", "channel", "time", "client"]) get(id).textContent = "";
  });
  dialog.showModal();
  dialog.scrollTop = list.scrollTop = list.scrollLeft = 0;
  setExpanded(false);
}
