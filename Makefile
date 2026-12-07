# MAKE MULTIWEATHER

all: clean update build

build:
	npm run build

clean:
	npm run clean

dry-run: build
	node dry-run.js

publish: build
	npm publish

start:
	npm start

test:
	npm test

update:
	-ncu -u -x chai
	-ncu -u --target minor
	-rm -rf ./node_modules
	-rm -f package-lock.json
	npm install
	npm run build

.PHONY: all build clean dry-run publish start test update
