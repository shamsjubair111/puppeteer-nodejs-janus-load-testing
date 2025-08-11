FROM node:20-alpine

# Install necessary dependencies for Chromium
RUN apk add --no-cache \
  chromium \
  nss \
  freetype \
  harfbuzz \
  ca-certificates \
  ttf-freefont \
  alsa-lib \
  libxcomposite \
  libxdamage \
  libxrandr \
  libx11 \
  libxext \
  libxfixes \
  libxrender \
  libxtst \
  libdrm \
  mesa-gl \
  udev \
  dbus \
  bash

# Set env so Puppeteer knows where Chromium is
ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser

# Set working directory
WORKDIR /app

# Copy package.json and install only dependencies
COPY package*.json ./
RUN npm install

# Copy the rest of the code including .y4m files
COPY . .

# Default command
CMD ["node", "singlebrowser.js"]