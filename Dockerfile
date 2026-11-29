# 1. Use the official lightweight Python image
FROM python:3.11-slim

# 2. Prevent Python from writing .pyc files and buffer stdout/stderr
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# 3. Set the directory inside the container
WORKDIR /app

# 4. Install system dependencies needed for PostgreSQL
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# 5. Copy the configuration file and build/install your app dependencies
# (This leverages Docker's caching so dependencies don't reinstall unless pyproject.toml changes)
COPY pyproject.toml /app/
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir . && \
    pip install --no-cache-dir gunicorn

# 6. Copy the rest of your application code
COPY . /app/

# 7. Collect static files for Django admin/styles
RUN python manage.py collectstatic --noinput

# 8. Tell Cloud Run to route traffic to port 8000
EXPOSE 8000

# 9. Run database migrations first, then start the web server (Gunicorn)
CMD ["sh", "-c", "python manage.py migrate && gunicorn config.wsgi:application --bind 0.0.0.0:8000"]
