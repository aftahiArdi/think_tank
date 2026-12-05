FROM tt-speed-lab-api:baseline
RUN python -m pip install --disable-pip-version-check --no-cache-dir "psycopg[binary,pool]==3.2.13"
COPY app_lab.py wsgi.conf.py seed.py /app/
