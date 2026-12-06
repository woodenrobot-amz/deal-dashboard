import importlib.util
import unittest
from datetime import datetime, timezone
from pathlib import Path

spec = importlib.util.spec_from_file_location("overnight", Path(__file__).with_name("overnight-discovery.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class ScheduleTests(unittest.TestCase):
    def test_winter(self):
        now = datetime(2026,12,6,6,45,tzinfo=timezone.utc)
        p = m.plan(now,"0 6 * * *")
        self.assertEqual([t for _,t in p], [t for _,_,t in m.TASKS])
        self.assertEqual(m.plan(now,"0 5 * * *"),[])
    def test_summer(self):
        now = datetime(2026,7,1,6,45,tzinfo=timezone.utc)
        self.assertEqual(len(m.plan(now,"0 5 * * *")),4)
        self.assertEqual(m.plan(now,"0 6 * * *"),[])
    def test_delayed(self):
        now = datetime(2026,12,6,10,45,tzinfo=timezone.utc)
        self.assertEqual(len(m.plan(now,"0 6 * * *")),4)
    def test_stale(self):
        now = datetime(2026,12,6,13,tzinfo=timezone.utc)
        self.assertEqual(m.plan(now,"0 6 * * *"),[])
    def test_revised_times(self):
        p = m.plan(datetime(2026,12,7,6,0,tzinfo=timezone.utc),"")
        self.assertEqual([(d.hour,d.minute) for d,_ in p],[(1,0),(3,30),(4,45),(6,0)])
    def test_manual(self):
        self.assertEqual(len(m.plan(datetime.now(timezone.utc),"")),4)

if __name__ == "__main__":
    unittest.main()
