# Orbital Data Center (ODC)

[简体中文](README.zh-CN.md)

ODC is a lightweight `Three.js` single-page visualization for large-scale satellite orbit rendering around Earth, with dynamic LOD switching and cinematic Earth atmosphere effects.

## Features

- GPU-driven rendering for large orbit point sets
- Dynamic LOD (`FULL` / `COARSE`) with optional `Force Full` override
- Day/night Earth maps, cloud layer, haze layer, and atmospheric look
- Orbit view and ground view camera modes
- Dawn-dusk aligned quick view
- Built-in performance panel (FPS, frame timing, active points)
- Chinese/English HUD language switch
- Built-in lo-fi music service (Web Audio synthesis, no backend required)

## Project Structure

```text
.
|- index.html
|- README.md
|- README.zh-CN.md
`- assets/
   `- js/
      `- lofi-music-service.js
   `- textures/earth/
      |- sss_earth_day_8k.jpg
      |- sss_earth_night_8k.jpg
      |- sss_earth_clouds_8k.jpg
      |- sss_earth_spec_8k.png
      `- sss_earth_normal_8k.png
```

## Getting Started

Use a local HTTP server (do not open via `file://`).

```powershell
python -m http.server 8080
```

Then open `http://localhost:8080`.

Alternative:

```powershell
npx serve .
```

## Controls

- Orbit mode:
  - Drag to rotate camera
  - Mouse wheel to zoom
- `Earth View`: return to orbit camera mode
- `Ground View`: click a point on Earth, then drag to look around
- `Dawn-Dusk View`: align camera with the dawn-dusk plane
- `Pause/Play`: pause or resume simulation time

## HUD Parameters

- `Speed`: simulation speed (`1x` to `5000x`)
- `FOV`: camera field of view (`20` to `95`)
- `Sat Glow`: satellite glow intensity
- `Music`: toggle lo-fi playback and adjust volume
- `Force Full`: force `FULL` LOD at any altitude
- `Clouds` / `Haze` / `Night Map`: Earth visual toggles
- `Performance`: show or hide performance metrics

## Performance Tips

- Keep dynamic LOD enabled for stable frame rate.
- If FPS drops, disable `Force Full` first.
- Turn off `Clouds`, `Haze`, or `Night Map` on lower-end GPUs.
- Ensure browser hardware acceleration and WebGL are enabled.

## Notes

- This project is a static frontend page (no build step, no backend).
- Main implementation lives in `index.html`.

## Lo-fi Music Service

- Music service implementation lives in `assets/js/lofi-music-service.js`.
- Uses browser-side `Web Audio API` synthesis, so no external streaming service is required.
- Volume and playback intent are saved in `localStorage`.
- Due to browser autoplay policy, the first audible playback still requires a user interaction.
