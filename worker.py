import sys
from pipeline.launch import main

if __name__ == "__main__":
    if '--no-ui' not in sys.argv:
        sys.argv.append('--no-ui')
    main()
