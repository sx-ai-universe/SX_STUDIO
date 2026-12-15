import os
import tempfile

# Must be set before sx_engine is imported: tests use a throwaway database.
os.environ["SX_DATA_DIR"] = tempfile.mkdtemp(prefix="sx_test_")
os.environ["SX_ENGINE_TOKEN"] = "test-token"
os.environ["SX_MODELS_DIR"] = tempfile.mkdtemp(prefix="sx_test_models_")  # never touch the real models
os.environ["SX_OLLAMA_URL"] = "http://127.0.0.1:9"  # nothing listens there: tests never see a real Ollama
