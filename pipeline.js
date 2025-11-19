import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import fetch from "node-fetch";

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: "inherit" });
    p.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error("FFmpeg error code " + code));
    });
  });
}

export async function processVideoPipeline({ inputPath, speed, watermarkUrl, watermarkPos, tmpDir }) {
  const base = path.join(tmpDir, String(Date.now()) + "_" + path.basename(inputPath));
  const sped = base + "_speed.mp4";
  const spleeterOut = base + "_spleeter";
  const musicless = base + "_clean.mp4";
  const withWatermark = base + "_wm.mp4";
  const finalOut = base + "_final.mp4";

  // 1) Acelerar vídeo
  const setpts = (1 / (speed || 1.4)).toFixed(6);
  await runFFmpeg([
    "-y", "-i", inputPath,
    "-filter:v", `setpts=${setpts}*PTS`,
    "-an",
    sped
  ]);

  // 2) Separar voz e instrumental com Spleeter
  await runCmd("spleeter", [
    "separate",
    "-p", "spleeter:2stems",
    "-o", spleeterOut,
    sped
  ]);

  const vocals = path.join(spleeterOut, path.basename(sped, ".mp4"), "vocals.wav");

  // 3) Recombinar voz com vídeo
  await runFFmpeg([
    "-y",
    "-i", sped,
    "-i", vocals,
    "-map", "0:v",
    "-map", "1:a",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "128k",
    musicless
  ]);

  // 4) Aplicar watermark
  let wmExpr = "main_w-overlay_w-10:main_h-overlay_h-10";
  if (watermarkPos === "top-left") wmExpr = "10:10";
  if (watermarkPos === "top-right") wmExpr = "main_w-overlay_w-10:10";
  if (watermarkPos === "bottom-left") wmExpr = "10:main_h-overlay_h-10";

  let waterImg = null;
  if (watermarkUrl) {
    waterImg = base + "_water.png";
    const r = await fetch(watermarkUrl);
    if (!r.ok) throw new Error("Falha ao baixar watermark");
    await fs.writeFile(waterImg, Buffer.from(await r.arrayBuffer()));
    await runFFmpeg([
      "-y",
      "-i", musicless,
      "-i", waterImg,
      "-filter_complex", `overlay=${wmExpr}`,
      "-c:a", "copy",
      withWatermark
    ]);
  } else {
    await fs.copyFile(musicless, withWatermark);
  }

  // 5) Formato final vertical 1080x1920
  await runFFmpeg([
    "-y",
    "-i", withWatermark,
    "-vf", "scale=1080:-2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2",
    "-r", "30",
    "-c:v", "libx264",
    "-preset", "fast",
    "-crf", "18",
    "-c:a", "aac",
    finalOut
  ]);

  return { finalPath: finalOut };
}

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "inherit" });
    p.on("close", code => code === 0 ? resolve() : reject(new Error(cmd + " error")));
  });
}
