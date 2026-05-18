class ExecuteActivityInput:
    def __init__(self, fn, args, executor, headers):
        self.fn = fn
        self.args = args
        self.executor = executor
        self.headers = headers

class ExecuteWorkflowInput:
    def __init__(self, type, run_fn, args, headers):
        self.type = type
        self.run_fn = run_fn
        self.args = args
        self.headers = headers
