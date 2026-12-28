FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py library.py notebooks.py ./
RUN useradd --uid 1000 --create-home quiet && mkdir /data && chown quiet /data
USER quiet
ENV QUIET_DATA=/data QUIET_HOST=0.0.0.0 PORT=8000
VOLUME /data
EXPOSE 8000
CMD ["python", "server.py"]
