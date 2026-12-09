"""Worker must not raise when Qt deleted its signals first (app quitting)."""

from PyQt6 import sip
from PyQt6.QtCore import QCoreApplication

from vars_gridview.lib.runtime.runnables import Worker


def _app():
    return QCoreApplication.instance() or QCoreApplication([])


def test_run_after_signals_deleted_does_not_raise():
    _app()
    for fn in (lambda: 1, lambda: 1 / 0):  # result path and error path
        worker = Worker(fn)
        sip.delete(worker.signals)
        worker.run()  # raised "wrapped C/C++ object ... has been deleted" before


def test_run_still_reports_result():
    app = _app()
    got = []
    worker = Worker(lambda: 42)
    worker.signals.result.connect(got.append)
    worker.run()
    app.processEvents()
    assert got == [42]
