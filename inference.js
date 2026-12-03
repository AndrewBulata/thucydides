let encoder;
self.onmessage = async ({ data: query }) => {
  try {
    const { env, pipeline } = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js');
    env.allowLocalModels = false;
    env.backends.onnx.wasm.numThreads = 1;
    encoder ??= await pipeline('feature-extraction', 'Xenova/all-mpnet-base-v2', {
      revision: 'e086c5e0b3a57b0ce46dd6d9c0662948860b35f3',
      device: 'wasm',
      dtype: 'q8',
      progress_callback: ({ status, file, progress }) => {
        if (status === 'progress' && file?.endsWith('.onnx') && Number.isFinite(progress)) {
          self.postMessage({ progress: Math.floor(progress) });
        }
      },
    });
    const output = await encoder(query, { pooling: 'mean', normalize: true, truncation: true, max_length: 384 });
    self.postMessage({ vector: output.data }, [output.data.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
