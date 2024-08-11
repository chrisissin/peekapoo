#!/bin/bash
gcloud init ;
gcloud auth login ; 
gcloud auth configure-docker ;
docker buildx build --platform linux/amd64 -t gcr.io/peekapo-e9f64/my-cloud-run-app . ;
docker push gcr.io/peekapo-e9f64/my-cloud-run-app ;
gcloud run deploy --image gcr.io/peekapo-e9f64/my-cloud-run-app --platform managed