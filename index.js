import express from "express";
import fetch from "node-fetch";
import { v4 as uuidv4 } from "uuid";
import fs from "fs/promises";
import path from "path";
import os from "os";
import { processVideoPipeline } from "./pipeline.js";

const app = express();
app.use(express.json({ limit: "500mb" }));

const WORKER_API_KEY = process.env.WORKER_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const OUTPUT_BUCKET = process.env.PROCESSED_BUCKET || "processed";

app.post("/api/processVideos", async (req, res) => {
  try {
    // Autenticação
    const auth = req.headers.authorization || "";
    if (!auth || !auth.startsWith("Bearer ") || auth.split(" ")[1] !== WORKER_API_KEY) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { jobId, files, watermark, options } = req.body;

    if (!jobId || !files || files.length === 0) {
      return res.status(400).json({ error: "Payload inválido" });
    }

    const tmpDir = path.join(os.tmpdir(), "replimind", jobId);
    await fs.mkdir(tmpDir, { recursive: true });

    const results = [];

    for (const file of files) {
      try {
        const inputName = file.inputName;
        const inputUrl = file.url;
        const localPath = path.join(tmpDir, inputName);

        // Baixar vídeo
        const r = await fetch(inputUrl);
        if (!r.ok) throw new Error("Erro ao baixar " + inputUrl);
        const buf = Buffer.from(await r.arrayBuffer());
        await fs.writeFile(localPath, buf);

        // Processar vídeo
        const { finalPath } = await processVideoPipeline({
          inputPath: localPath,
          speed: options.speed || 1.4,
          watermarkUrl: watermark,
          watermarkPos: options.watermarkPos || "bottom-right",
          tmpDir
        });

        // Upload do vídeo final para Supabase
        const finalFile = await fs.readFile(finalPath);
        const dest = `${jobId}/${path.basename(finalPath)}`;

        const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${OUTPUT_BUCKET}/${encodeURIComponent(dest)}`, {
          method: "PUT",
          headers: {
            "Authorization": `Bearer ${SUPABASE_SERVICE_KEY}`,
            "Content-Type": "video/mp4"
          },
          body: finalFile
        });

        if (!up.ok) {
          const text = await up.text();
          throw new Error("Falha no upload do vídeo final: " + text);
        }

        const publicUrl = `${SUPABASE_URL.replace("https://","")}/storage/v1/object/public/${OUTPUT_BUCKET}/${encodeURIComponent(dest)}`;

        results.push({
          inputName,
          status: "sucesso",
          url: publicUrl
        });

      } catch (error) {
        results.push({
          inputName: file.inputName,
          status: "erro",
          mensagem: String(error)
        });
      }
    }

    return res.status(200).json({
      resultado: results,
      detalhes: "Processamento concluído!",
      sugestao: "Baixe seus vídeos abaixo"
    });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: String(err) });
  }
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log("Worker rodando na porta " + PORT));
