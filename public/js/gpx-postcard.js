window.GpxPostcard = (() => {
  function draw(canvas, photo, opened, height, position) {
    canvas.width = 1080;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const scale = Math.max(canvas.width / photo.width, canvas.height / photo.height);
    const photoWidth = photo.width * scale;
    const photoHeight = photo.height * scale;
    ctx.fillStyle = "#171413";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(photo, (canvas.width - photoWidth) / 2, (canvas.height - photoHeight) / 2, photoWidth, photoHeight);

    const cardWidth = 492;
    const cardHeight = 376;
    const x = position.endsWith("right") ? canvas.width - cardWidth - 54 : 54;
    const y = position.startsWith("top") ? 64 : canvas.height - cardHeight - 80;
    const stats = GpxPng.rideStats(opened.gpx, opened.name, opened.points);

    const panel = new Path2D();
    panel.roundRect(x, y, cardWidth, cardHeight, 30);
    ctx.fillStyle = "rgba(20, 16, 14, 0.88)";
    ctx.fill(panel);
    ctx.strokeStyle = "rgba(255, 243, 231, 0.35)";
    ctx.lineWidth = 2;
    ctx.stroke(panel);
    ctx.textBaseline = "top";
    ctx.fillStyle = "#fff4e9";
    ctx.font = "700 30px system-ui, sans-serif";
    ctx.fillText(GpxPng.formatDate(stats.date).toUpperCase(), x + 30, y + 24, cardWidth - 60);
    GpxPng.drawOutline(ctx, opened.gpx.paths, { x: x + 45, y: y + 85, width: cardWidth - 90, height: 175 }, 7, 1.5);

    ctx.fillStyle = "rgba(255, 243, 231, 0.25)";
    ctx.fillRect(x + 30, y + 282, cardWidth - 60, 2);
    ctx.fillStyle = "#fff4e9";
    ctx.font = "750 37px system-ui, sans-serif";
    ctx.fillText((stats.distanceMeters / 1000).toFixed(2) + " km", x + 30, y + 304, 208);
    ctx.textAlign = "right";
    ctx.fillText(GpxPng.formatDuration(stats.elapsedMs), x + cardWidth - 30, y + 304, 208);
    ctx.font = "600 17px system-ui, sans-serif";
    ctx.fillText("ELAPSED", x + cardWidth - 30, y + 346);
  }

  function bind(download) {
    const dialog = document.getElementById("ride-postcard");
    const input = document.getElementById("postcard-photo");
    const format = document.getElementById("postcard-format");
    const position = document.getElementById("postcard-position");
    const canvas = document.getElementById("postcard-canvas");
    const status = document.getElementById("postcard-status");
    const button = document.getElementById("btn-download-postcard");
    let opened;
    let photo;
    let revision = 0;

    function clearPhoto() {
      revision++;
      photo?.close();
      photo = null;
      canvas.classList.add("hidden");
      canvas.width = canvas.height = 1;
      button.disabled = true;
    }

    function preview() {
      if (!photo || !opened) return;
      draw(canvas, photo, opened, Number(format.value), position.value);
      canvas.classList.remove("hidden");
      button.disabled = false;
    }

    input.addEventListener("change", async () => {
      clearPhoto();
      const file = input.files[0];
      if (!file) return;
      const request = revision;
      status.textContent = "Opening photo…";
      try {
        const decoded = await createImageBitmap(file);
        if (request !== revision || !dialog.open) {
          decoded.close();
          return;
        }
        photo = decoded;
        preview();
        status.textContent = "Choose the corner that leaves the main subject clear.";
      } catch {
        if (request === revision && dialog.open) status.textContent = "Could not open this photo. Try a JPEG, PNG, or WebP image.";
      }
    });
    format.addEventListener("change", preview);
    position.addEventListener("change", preview);
    button.addEventListener("click", async () => {
      if (!photo || !opened || button.disabled) return;
      const request = revision;
      const filename = opened.name.replace(/\.gpx$/i, "") + "-postcard.png";
      button.disabled = true;
      try {
        const blob = await GpxPng.encode(canvas);
        if (dialog.open && request === revision) {
          download(blob, filename);
          status.textContent = "Postcard PNG downloaded.";
        }
      } catch (error) {
        if (request === revision) status.textContent = error.message;
      } finally {
        if (request === revision) button.disabled = false;
      }
    });
    dialog.addEventListener("close", () => {
      clearPhoto();
      opened = null;
      input.value = "";
    });
    return (ride) => {
      if (!ride || dialog.open) return;
      opened = ride;
      status.textContent = "Choose a photo from your computer.";
      dialog.showModal();
    };
  }

  return { bind };
})();
