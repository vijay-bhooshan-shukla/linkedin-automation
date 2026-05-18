class SentryActivityInboundInterceptor:
    def __init__(self, next):
        self.next = next

class SentryWorkflowInboundInterceptor:
    def __init__(self, next):
        self.next = next
