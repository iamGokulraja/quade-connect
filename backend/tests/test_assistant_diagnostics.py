import pathlib
import sys
import unittest

import httpx

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app.main import _provider_error_summary


class AssistantDiagnosticsTest(unittest.TestCase):
    def test_provider_error_logs_only_code_and_safe_category(self):
        response = httpx.Response(
            401,
            json={"error": {
                "code": "invalid_api_key",
                "message": "Invalid API key for employee raja@example.com: gsk-secretvalue123",
            }},
        )

        code, category = _provider_error_summary(response)

        self.assertEqual(code, "invalid_api_key")
        self.assertEqual(category, "authentication_rejected")
        self.assertNotIn("raja", category)
        self.assertNotIn("gsk-", category)


if __name__ == "__main__":
    unittest.main()
