/* eslint-disable */
import Module from 'module';

// Intercept 'server-only' resolution before any dynamic imports
const originalResolveFilename = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (request: string, parent: any, isMain: boolean, options: any) {
  if (request === 'server-only') {
    return 'mock-server-only';
  }
  return originalResolveFilename.apply(this, arguments);
};

require.cache['mock-server-only'] = {
  id: 'mock-server-only',
  filename: 'mock-server-only',
  loaded: true,
  exports: {}
} as any;

// Simple assert helper
function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runTests() {
  console.log('Starting Next.js submit-code API route unit tests...');

  // Dynamically import the route handler after module mocking is complete
  const { POST } = await import('../src/app/api/linkedin-login/submit-code/route');

  // Mock global fetch
  let fetchMock: (url: string, init?: any) => Promise<any> = () => {
    throw new Error('Fetch mock not initialized');
  };
  
  (global as any).fetch = (url: string, init?: any) => {
    return fetchMock(url, init);
  };

  // Test case 1: Helper succeeds
  {
    console.log('\n--- Test Case 1: Helper succeeds ---');
    fetchMock = async (url: string, init?: any) => {
      if (url.endsWith('/health')) {
        return new Response('', { status: 200 });
      }
      return new Response(JSON.stringify({
        status: 'LOGIN_SUCCESS',
        currentUrl: 'https://www.linkedin.com/feed/',
        pageTitle: 'LinkedIn'
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const req = new Request('http://localhost/api/linkedin-login/submit-code', {
      method: 'POST',
      body: JSON.stringify({ code: '123456', runId: 'test-run-success', email: 'simrankaur9jobs@gmail.com', password: 'password123' })
    });

    const res = await POST(req);
    const data = await res.json();

    console.log('Result data:', data);
    assert(res.status === 200, 'Status should be 200');
    assert(data.ok === true, 'ok should be true');
    assert(data.status === 'LOGIN_SUCCESS', 'status should be LOGIN_SUCCESS');
  }

  // Test case 2: Helper returns HTML 502
  {
    console.log('\n--- Test Case 2: Helper returns HTML 502 ---');
    fetchMock = async (url: string, init?: any) => {
      if (url.endsWith('/health')) {
        return new Response('', { status: 200 });
      }
      return new Response('<html>502 Bad Gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' }
      });
    };

    const req = new Request('http://localhost/api/linkedin-login/submit-code', {
      method: 'POST',
      body: JSON.stringify({ code: '123456', runId: 'test-run-502', email: 'simrankaur9jobs@gmail.com', password: 'password123' })
    });

    const res = await POST(req);
    const data = await res.json();

    console.log('Result data:', data);
    assert(data.ok === false, 'ok should be false');
    assert(data.status === 'CODE_SUBMIT_FAILED', 'status should be CODE_SUBMIT_FAILED');
    assert(data.error === 'Python manual login helper unavailable', 'error matches expectation');
    assert(data.details.includes('502'), 'details should mention status 502');
  }

  // Test case 3: Helper unavailable (network error)
  {
    console.log('\n--- Test Case 3: Helper unavailable ---');
    fetchMock = async (url: string, init?: any) => {
      if (url.endsWith('/health')) {
        return new Response('', { status: 200 });
      }
      throw new Error('connect ECONNREFUSED 127.0.0.1:8765');
    };

    const req = new Request('http://localhost/api/linkedin-login/submit-code', {
      method: 'POST',
      body: JSON.stringify({ code: '123456', runId: 'test-run-unavailable', email: 'simrankaur9jobs@gmail.com', password: 'password123' })
    });

    const res = await POST(req);
    const data = await res.json();

    console.log('Result data:', data);
    assert(data.ok === false, 'ok should be false');
    assert(data.status === 'CODE_SUBMIT_FAILED', 'status should be CODE_SUBMIT_FAILED');
    assert(data.error === 'Python manual login helper unavailable', 'error matches expectation');
    assert(data.details.includes('ECONNREFUSED'), 'details should contain error message');
  }

  // Test case 4: Helper hangs and times out
  {
    console.log('\n--- Test Case 4: Helper times out ---');
    fetchMock = async (url: string, init?: any) => {
      if (url.endsWith('/health')) {
        return new Response('', { status: 200 });
      }
      // Simulate timeout abort
      const abortError = new Error('The user aborted a request.');
      abortError.name = 'AbortError';
      throw abortError;
    };

    const req = new Request('http://localhost/api/linkedin-login/submit-code', {
      method: 'POST',
      body: JSON.stringify({ code: '123456', runId: 'test-run-timeout', email: 'simrankaur9jobs@gmail.com', password: 'password123' })
    });

    const res = await POST(req);
    const data = await res.json();

    console.log('Result data:', data);
    assert(data.ok === false, 'ok should be false');
    assert(data.status === 'CODE_SUBMIT_TIMEOUT', 'status should be CODE_SUBMIT_TIMEOUT');
    assert(data.error === 'Python manual login helper timed out', 'error matches expectation');
  }

  console.log('\nAll Next.js submit-code API route tests passed successfully!');
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
