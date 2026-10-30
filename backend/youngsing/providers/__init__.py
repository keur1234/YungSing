"""Pluggable AI / import providers.

Each provider exposes a small interface so models can be swapped later:
  SeparationProvider.separate(input_wav, out_dir, mode, ctx) -> dict
  TranscriptionProvider.transcribe(vocals_wav, language, ctx) -> dict (lyrics JSON + diagnostics)
"""
