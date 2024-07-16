<script type="module">
  // Import the functions you need from the SDKs you need
  import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-app.js";
  import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.12.3/firebase-analytics.js";
  // TODO: Add SDKs for Firebase products that you want to use
  // https://firebase.google.com/docs/web/setup#available-libraries

  // Your web app's Firebase configuration
  // For Firebase JS SDK v7.20.0 and later, measurementId is optional
  const firebaseConfig = {
    apiKey: "AIzaSyDLbgcGbx4CLzUUyOiA_Wno1ZoeykihMX8",
    authDomain: "peekapo-e9f64.firebaseapp.com",
    projectId: "peekapo-e9f64",
    storageBucket: "peekapo-e9f64.appspot.com",
    messagingSenderId: "268854529090",
    appId: "1:268854529090:web:77508b89ed83b18fc731db",
    measurementId: "G-QMRC0DRCZF"
  };

  // Initialize Firebase
  const app = initializeApp(firebaseConfig);
  const analytics = getAnalytics(app);
</script>
