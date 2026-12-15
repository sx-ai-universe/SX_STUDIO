import os
import tempfile

# Must be set before sx_engine is imported: tests use a throwaway database.
os.environ["SX_DATA_DIR"] = tempfile.mkdtemp(prefix="sx_test_")
os.environ["SX_ENGINE_TOKEN"] = "test-token"
