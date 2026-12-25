"""Start the demo app with its clock moved to Thursday 24 December 2026, 10:00."""
import datetime as _dt, sys, time
start = float(open("epoch").read())
OFF = _dt.datetime(2026, 12, 24, 10, 0).timestamp() - start
import uvicorn, fastapi, pydantic  # before the swap, so only the app sees it
_real, _date = _dt.datetime, _dt.date
class datetime(_real):
    @classmethod
    def now(cls, tz=None): return cls.fromtimestamp(time.time() + OFF, tz)
    @classmethod
    def today(cls): return cls.now()
class date(_date):
    @classmethod
    def today(cls): return cls.fromtimestamp(time.time() + OFF)
_dt.datetime, _dt.date = datetime, date
sys.path.insert(0, ".")
from backend.main import app
_dt.datetime, _dt.date = _real, _date
uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]))
