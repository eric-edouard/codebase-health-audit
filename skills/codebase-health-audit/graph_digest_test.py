import unittest

import graph_digest


class GraphDigestTest(unittest.TestCase):
    def test_selftest(self):
        graph_digest.selftest()


if __name__ == "__main__":
    unittest.main()
