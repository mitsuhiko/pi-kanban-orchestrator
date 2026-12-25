#!/bin/sh
# Links the host packages of a Pi Roam checkout (../pi) into node_modules: a plugin gets them from the running Pi, so
# they are no dependencies of its own, but type checks and tests here need them.
cd "$(dirname "$0")/.." || exit 1
PI=$(cd "${PI:-../pi}" && pwd)
for p in chord pi-schema pi-durable pi-ai pi-env elanor-react elanor-icons-react elanor-markdown; do
	for from in "$PI/node_modules" "$PI/apps/roam/node_modules"; do
		[ -e "$from/@earendil-works/$p" ] && [ ! -e "node_modules/@earendil-works/$p" ] && mkdir -p node_modules/@earendil-works && ln -s "$from/@earendil-works/$p" "node_modules/@earendil-works/$p"
	done
done
for p in react react-dom @types/react @types/react-dom @base-ui/react marked; do
	[ -e "node_modules/$p" ] || { mkdir -p "node_modules/$(dirname "$p")"; ln -s "$PI/node_modules/$p" "node_modules/$p"; }
done
